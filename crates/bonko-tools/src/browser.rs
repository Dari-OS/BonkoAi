//! `browser`: drive a local Chromium through the DevTools protocol.
//!
//! One browser and one tab are started on the first call and kept for the
//! tool's lifetime, so pages, cookies and form state carry over between
//! calls. Clones of the tool share the same session. Call
//! [`Browser::close`] to shut it down; dropping the last clone kills it.
//!
//! Forms: `fields` lists a page's form controls with a selector for each,
//! `fill` sets several of them at once, and `upload` puts a file from the
//! configured [`upload_dir`](BrowserConfig::upload_dir) into a file input.
//!
//! Logging in is left to the person at the window: the tool never types
//! into a password field, and changes nothing on a page of a
//! [`login_hosts`](BrowserConfig::login_hosts) site. [`Browser::changes_page`]
//! tells which calls change a page, so an agent can require the user's
//! confirmation for them.
//!
//! A page that does not finish loading within
//! [`page_timeout`](BrowserConfig::page_timeout) is read as far as it got.

use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use chromiumoxide::Browser as Chrome;
use chromiumoxide::BrowserConfig as ChromeConfig;
use chromiumoxide::Page;
use chromiumoxide::cdp::browser_protocol::dom::SetFileInputFilesParams;
use chromiumoxide::page::ScreenshotParams;
use futures::StreamExt;
use rig_core::tool::{Tool, ToolContext, ToolErrorKind, ToolExecutionError};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

/// How the browser is started.
#[derive(Debug, Clone)]
pub struct BrowserConfig {
    /// Run without a window. Default `true`.
    pub headless: bool,
    /// Chromium or Chrome binary; `None` lets chromiumoxide find one.
    pub executable: Option<PathBuf>,
    /// Pass `--no-sandbox` (needed in some containers). Default `false`.
    pub no_sandbox: bool,
    /// Where screenshots are written. Default: the system temp folder.
    pub screenshot_dir: PathBuf,
    /// Cap on page text returned per call, in bytes. Default 30 000.
    pub max_text: usize,
    /// Chromium profile folder, so logins and cookies outlast the browser;
    /// `None` starts with a fresh temporary profile.
    pub profile_dir: Option<PathBuf>,
    /// Folder whose files `upload` may put into file inputs; `None`
    /// disables `upload`.
    pub upload_dir: Option<PathBuf>,
    /// Sites where the person logs in (a host and its subdomains): on their
    /// pages the tool only reads. Default: the Austrian ID Austria and
    /// Handy-Signatur login sites.
    pub login_hosts: Vec<String>,
    /// How long loading a page, or any other DevTools call, may take. A
    /// page still loading after it is read as far as it got. Default 20 s.
    pub page_timeout: Duration,
}

/// The login sites of [`BrowserConfig::login_hosts`]' default.
pub const DEFAULT_LOGIN_HOSTS: &[&str] = &[
    "id-austria.gv.at",
    "eid.oesterreich.gv.at",
    "a-trust.at",
    "handy-signatur.at",
];

impl Default for BrowserConfig {
    fn default() -> Self {
        Self {
            headless: true,
            executable: None,
            no_sandbox: false,
            screenshot_dir: std::env::temp_dir(),
            max_text: 30_000,
            profile_dir: None,
            upload_dir: None,
            login_hosts: DEFAULT_LOGIN_HOSTS
                .iter()
                .map(|h| (*h).to_owned())
                .collect(),
            page_timeout: Duration::from_secs(20),
        }
    }
}

struct Session {
    chrome: Chrome,
    page: Page,
    handler: JoinHandle<()>,
    /// The temporary profile folder to remove on close, if one was made.
    temp_profile: Option<PathBuf>,
}

/// Numbers temporary profile folders within this process.
static PROFILES: AtomicUsize = AtomicUsize::new(0);

/// The `browser` tool. See the [module docs](self).
#[derive(Clone)]
pub struct Browser {
    config: Arc<BrowserConfig>,
    session: Arc<Mutex<Option<Session>>>,
    screenshots: Arc<AtomicUsize>,
}

impl std::fmt::Debug for Browser {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Browser")
            .field("config", &self.config)
            .finish_non_exhaustive()
    }
}

impl Default for Browser {
    fn default() -> Self {
        Self::new(BrowserConfig::default())
    }
}

/// Arguments of `browser`: one action per call.
#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum BrowserArgs {
    /// Load a URL and return its title and text.
    Open {
        /// The URL to load.
        url: String,
    },
    /// Return the current page's visible text.
    Text,
    /// List the current page's links.
    Links,
    /// Click the first element matching a CSS selector.
    Click {
        /// CSS selector.
        selector: String,
    },
    /// Type into the first element matching a CSS selector.
    Type {
        /// CSS selector.
        selector: String,
        /// Text to type.
        text: String,
        /// Press Enter afterwards.
        #[serde(default)]
        submit: bool,
    },
    /// Save a full-page PNG screenshot and return its path.
    Screenshot,
    /// List the page's form controls and buttons, each with a selector.
    Fields,
    /// Set several form controls at once.
    Fill {
        /// The controls and their values.
        fields: Vec<FieldValue>,
    },
    /// Put a file from the upload folder into a file input.
    Upload {
        /// CSS selector of the `<input type=file>`.
        selector: String,
        /// File name in the upload folder.
        file: String,
    },
}

/// One control for `fill`.
#[derive(Debug, Clone, Deserialize, serde::Serialize)]
pub struct FieldValue {
    /// CSS selector, as `fields` lists it.
    pub selector: String,
    /// The value: text for inputs, an option's value or label for a select
    /// or radio group, `true`/`false` for a checkbox.
    pub value: String,
}

/// Why a browser action failed.
#[derive(Debug, thiserror::Error)]
pub enum BrowserError {
    /// Chromium could not be started.
    #[error("could not start the browser: {0}")]
    Launch(String),
    /// A DevTools call failed (bad selector, navigation error, ...).
    #[error("{0}")]
    Cdp(#[from] chromiumoxide::error::CdpError),
    /// A screenshot could not be saved.
    #[error("could not save screenshot: {0}")]
    Io(#[from] std::io::Error),
    /// The action is not allowed here (a login page or password field, a
    /// file outside the upload folder).
    #[error("{0}")]
    Refused(String),
}

/// Lists form controls and buttons as JSON. Password values are never read.
const FIELDS_JS: &str = r#"(() => {
  const esc = (v) => (window.CSS && CSS.escape) ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&');
  const sel = (el) => {
    if (el.id) return '#' + esc(el.id);
    const tag = el.tagName.toLowerCase();
    if (el.name) {
      const s = tag + '[name="' + el.name.replace(/"/g, '\\"') + '"]';
      if (el.type === 'radio') return s + '[value="' + (el.value || '').replace(/"/g, '\\"') + '"]';
      if (document.querySelectorAll(s).length === 1) return s;
    }
    const path = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.body; e = e.parentElement) {
      let i = 1;
      for (let p = e.previousElementSibling; p; p = p.previousElementSibling) if (p.tagName === e.tagName) i++;
      path.unshift(e.tagName.toLowerCase() + ':nth-of-type(' + i + ')');
    }
    return 'body > ' + path.join(' > ');
  };
  const clean = (t) => (t || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const label = (el) => {
    if (el.labels && el.labels.length) return clean(Array.from(el.labels).map(l => l.innerText).join(' '));
    const a = el.getAttribute('aria-label'); if (a) return clean(a);
    const by = el.getAttribute('aria-labelledby');
    if (by) return clean(by.split(/\s+/).map(id => (document.getElementById(id) || {}).innerText || '').join(' '));
    if (el.placeholder) return clean(el.placeholder);
    if (el.title) return clean(el.title);
    const row = el.closest('tr, .form-group, .row, li, div');
    return row ? clean(row.innerText).slice(0, 120) : '';
  };
  const shown = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const out = { url: location.href, title: document.title, fields: [], buttons: [] };
  for (const el of document.querySelectorAll('input, select, textarea')) {
    const type = (el.type || el.tagName).toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type) || !shown(el)) continue;
    const f = { selector: sel(el), type, label: label(el), name: el.name || null,
                required: !!el.required, disabled: !!el.disabled };
    if (type === 'password') f.value = '(password: the person types it)';
    else if (type === 'checkbox' || type === 'radio') { f.checked = el.checked; f.value = el.value; }
    else if (type === 'file') f.value = Array.from(el.files || []).map(x => x.name).join(', ');
    else f.value = el.value;
    if (el.tagName === 'SELECT')
      f.options = Array.from(el.options).slice(0, 60).map(o => ({ value: o.value, label: clean(o.text), selected: o.selected }));
    out.fields.push(f);
    if (out.fields.length >= 200) break;
  }
  for (const el of document.querySelectorAll('button, input[type=submit], input[type=button], a[role=button]')) {
    if (!shown(el)) continue;
    out.buttons.push({ selector: sel(el), text: clean(el.innerText || el.value || el.getAttribute('aria-label')),
                       submits: el.type === 'submit' && !!el.form });
    if (out.buttons.length >= 60) break;
  }
  return JSON.stringify(out);
})()"#;

/// Sets controls from `FIELDS` (a JSON array of `{selector, value}`), all or
/// none: it checks every target before changing any.
const FILL_JS: &str = r#"((fields) => {
  const yes = (v) => ['true', '1', 'yes', 'ja', 'x', 'on', 'checked'].includes(String(v).trim().toLowerCase());
  const targets = [];
  for (const f of fields) {
    let el;
    try { el = document.querySelector(f.selector); } catch (e) { return JSON.stringify({ error: 'bad selector ' + f.selector }); }
    if (!el) return JSON.stringify({ error: 'nothing matches ' + f.selector + '; read the form with `fields` again' });
    const type = (el.type || '').toLowerCase();
    if (type === 'password' || el.autocomplete === 'one-time-code' || el.autocomplete === 'current-password')
      return JSON.stringify({ error: f.selector + ' is a password or one-time-code field: the person types it themselves' });
    if (type === 'file') return JSON.stringify({ error: f.selector + ' is a file input: use `upload`' });
    if (el.disabled || el.readOnly) return JSON.stringify({ error: f.selector + ' is disabled or read-only' });
    targets.push([el, type, String(f.value), f.selector]);
  }
  const set = (el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, 'value');
    if (d && d.set) d.set.call(el, v); else el.value = v;
  };
  const fire = (el) => {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  };
  const done = [];
  for (const [el, type, v, s] of targets) {
    if (el.tagName === 'SELECT') {
      const want = v.trim().toLowerCase();
      const opt = Array.from(el.options).find(o => o.value.toLowerCase() === want)
        || Array.from(el.options).find(o => o.text.trim().toLowerCase() === want);
      if (!opt) { done.push(s + ': no option "' + v + '"'); continue; }
      set(el, opt.value); fire(el); done.push(s + ' = ' + opt.text.trim());
    } else if (type === 'checkbox') {
      if (el.checked !== yes(v)) el.click();
      done.push(s + (el.checked ? ' checked' : ' unchecked'));
    } else if (type === 'radio') {
      const group = el.name ? Array.from(document.querySelectorAll('input[type=radio]')).filter(r => r.name === el.name) : [el];
      const want = v.trim().toLowerCase();
      const pick = group.find(r => r.value.toLowerCase() === want)
        || group.find(r => Array.from(r.labels || []).some(l => l.innerText.trim().toLowerCase() === want))
        || (yes(v) ? el : null);
      if (!pick) { done.push(s + ': no choice "' + v + '"'); continue; }
      pick.click(); done.push(s + ' -> ' + (pick.value || 'on'));
    } else {
      el.focus(); set(el, v); fire(el); done.push(s + ' = ' + JSON.stringify(el.value));
    }
  }
  return JSON.stringify({ done });
})"#;

const PAGE_TEXT_JS: &str = "document.body ? document.body.innerText : ''";
const LINKS_JS: &str = "JSON.stringify(Array.from(document.querySelectorAll('a[href]')).slice(0, 200)\
    .map(a => ({ text: (a.innerText || '').trim().slice(0, 120), href: a.href })))";

impl Browser {
    /// A tool that starts the browser on first use with `config`.
    pub fn new(config: BrowserConfig) -> Self {
        Self {
            config: Arc::new(config),
            session: Arc::new(Mutex::new(None)),
            screenshots: Arc::new(AtomicUsize::new(0)),
        }
    }

    /// Whether a `browser` call with `args` (its JSON arguments) changes a
    /// page: `click`, `type`, `fill` and `upload` do; `open`, `text`,
    /// `links`, `fields` and `screenshot` only read or navigate. Calls that
    /// don't parse count as changing.
    pub fn changes_page(args: &serde_json::Value) -> bool {
        !matches!(
            args.get("action").and_then(serde_json::Value::as_str),
            Some("open" | "text" | "links" | "fields" | "screenshot")
        )
    }

    /// Whether the browser shows a window the person can use, for logging in.
    pub fn has_window(&self) -> bool {
        !self.config.headless
    }

    /// Close the browser if it is running. The next call starts a new one.
    pub async fn close(&self) {
        if let Some(mut s) = self.session.lock().await.take() {
            let _ = s.chrome.close().await;
            let _ = s.chrome.wait().await;
            s.handler.abort();
            if let Some(dir) = s.temp_profile {
                let _ = tokio::fs::remove_dir_all(dir).await;
            }
        }
    }

    async fn launch(&self) -> Result<Session, BrowserError> {
        let mut builder = ChromeConfig::builder();
        if !self.config.headless {
            builder = builder.with_head();
        }
        if self.config.no_sandbox {
            builder = builder.no_sandbox();
        }
        if let Some(exe) = &self.config.executable {
            builder = builder.chrome_executable(exe);
        }
        // Each browser needs its own profile: Chromium refuses a second
        // instance on a profile in use.
        let temp_profile = match &self.config.profile_dir {
            Some(dir) => {
                builder = builder.user_data_dir(dir);
                None
            }
            None => {
                let dir = std::env::temp_dir().join(format!(
                    "bonko-browser-{}-{}",
                    std::process::id(),
                    PROFILES.fetch_add(1, Ordering::Relaxed)
                ));
                builder = builder.user_data_dir(&dir);
                Some(dir)
            }
        };
        let config = builder
            .request_timeout(self.config.page_timeout)
            .build()
            .map_err(BrowserError::Launch)?;
        let (chrome, mut events) = Chrome::launch(config)
            .await
            .map_err(|e| BrowserError::Launch(e.to_string()))?;
        let handler = tokio::spawn(async move { while events.next().await.is_some() {} });
        let page = chrome.new_page("about:blank").await?;
        Ok(Session {
            chrome,
            page,
            handler,
            temp_profile,
        })
    }

    async fn page_text(&self, page: &Page) -> Result<String, BrowserError> {
        let text: String = page
            .evaluate(PAGE_TEXT_JS)
            .await?
            .into_value()
            .unwrap_or_default();
        Ok(crate::truncate(text, self.config.max_text))
    }

    /// Refuse to change a page of a login site.
    async fn not_login(&self, page: &Page) -> Result<(), BrowserError> {
        let url = page.url().await?.unwrap_or_default();
        if let Some(host) = host_of(&url)
            && self.config.login_hosts.iter().any(|h| on_host(host, h))
        {
            return Err(BrowserError::Refused(format!(
                "{host} is a login page: the person logs in themselves in the browser window. Ask \
                 them to (with ask_user), then read the page again once they say they are done."
            )));
        }
        Ok(())
    }

    /// The upload folder's file `name`, refusing paths that leave it.
    fn upload_path(&self, name: &str) -> Result<PathBuf, BrowserError> {
        let Some(dir) = &self.config.upload_dir else {
            return Err(BrowserError::Refused(
                "uploads are not enabled for this browser".to_owned(),
            ));
        };
        let rel = Path::new(name);
        if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
            return Err(BrowserError::Refused(format!(
                "`{name}` is not a plain file name of the upload folder"
            )));
        }
        let path = dir.join(rel);
        if !path.is_file() {
            let mut names: Vec<String> = std::fs::read_dir(dir)
                .map(|it| {
                    it.filter_map(Result::ok)
                        .map(|e| e.file_name().to_string_lossy().into_owned())
                        .collect()
                })
                .unwrap_or_default();
            names.sort();
            return Err(BrowserError::Refused(format!(
                "no file `{name}` to upload; available: {}",
                if names.is_empty() {
                    "none (the person has to attach the document first)".to_owned()
                } else {
                    names.join(", ")
                }
            )));
        }
        Ok(path)
    }

    async fn act(&self, page: &Page, args: BrowserArgs) -> Result<String, BrowserError> {
        if matches!(
            args,
            BrowserArgs::Click { .. }
                | BrowserArgs::Type { .. }
                | BrowserArgs::Fill { .. }
                | BrowserArgs::Upload { .. }
        ) {
            self.not_login(page).await?;
        }
        match args {
            BrowserArgs::Open { url } => {
                // A slow page (ads, trackers) may never report it has
                // loaded; read what is there instead of failing.
                // (chromiumoxide waits 30 s for a navigation whatever its
                // request timeout, so the limit is applied here.)
                let loading = page.goto(url.as_str());
                let note = match tokio::time::timeout(self.config.page_timeout, loading).await {
                    Ok(Ok(_)) => "",
                    Ok(Err(chromiumoxide::error::CdpError::Timeout)) | Err(_) => {
                        "(The page did not finish loading in time; this is what had loaded.)\n"
                    }
                    Ok(Err(e)) => return Err(e.into()),
                };
                let title = page.get_title().await?.unwrap_or_default();
                let at = page.url().await?.unwrap_or(url);
                Ok(format!(
                    "{note}Title: {title}\nURL: {at}\n\n{}",
                    self.page_text(page).await?
                ))
            }
            BrowserArgs::Text => self.page_text(page).await,
            BrowserArgs::Links => {
                let links: String = page
                    .evaluate(LINKS_JS)
                    .await?
                    .into_value()
                    .unwrap_or_default();
                Ok(crate::truncate(links, self.config.max_text))
            }
            BrowserArgs::Click { selector } => {
                page.find_element(selector.as_str()).await?.click().await?;
                let at = page.url().await?.unwrap_or_default();
                let title = page.get_title().await?.unwrap_or_default();
                Ok(format!(
                    "Clicked `{selector}`. Now at {at} ({title}). Read the page with `text` or \
                     `fields` to see what changed."
                ))
            }
            BrowserArgs::Type {
                selector,
                text,
                submit,
            } => {
                let el = page.find_element(selector.as_str()).await?;
                let kind = el.string_property("type").await?.unwrap_or_default();
                let auto = el.attribute("autocomplete").await?.unwrap_or_default();
                if kind.eq_ignore_ascii_case("password")
                    || matches!(auto.as_str(), "current-password" | "one-time-code")
                {
                    return Err(BrowserError::Refused(format!(
                        "`{selector}` is a password or one-time-code field: the person types it \
                         themselves"
                    )));
                }
                el.click().await?.type_str(&text).await?;
                if submit {
                    el.press_key("Enter").await?;
                }
                Ok(format!(
                    "Typed into `{selector}`{}.",
                    if submit { " and pressed Enter" } else { "" }
                ))
            }
            BrowserArgs::Screenshot => {
                let png = page
                    .screenshot(ScreenshotParams::builder().full_page(true).build())
                    .await?;
                let n = self.screenshots.fetch_add(1, Ordering::Relaxed);
                let path = self
                    .config
                    .screenshot_dir
                    .join(format!("bonko-screenshot-{}-{n}.png", std::process::id()));
                tokio::fs::write(&path, png).await?;
                Ok(format!("Saved screenshot to {}", path.display()))
            }
            BrowserArgs::Fields => {
                let json: String = page
                    .evaluate(FIELDS_JS)
                    .await?
                    .into_value()
                    .unwrap_or_default();
                Ok(crate::truncate(json, self.config.max_text))
            }
            BrowserArgs::Fill { fields } => {
                if fields.is_empty() {
                    return Err(BrowserError::Refused("`fields` is empty".to_owned()));
                }
                let arg = serde_json::to_string(&fields).unwrap_or_else(|_| "[]".to_owned());
                let out: String = page
                    .evaluate(format!("({FILL_JS})({arg})"))
                    .await?
                    .into_value()
                    .unwrap_or_default();
                let v: serde_json::Value = serde_json::from_str(&out).unwrap_or_default();
                if let Some(e) = v.get("error").and_then(serde_json::Value::as_str) {
                    return Err(BrowserError::Refused(format!("nothing was filled: {e}")));
                }
                let done: Vec<&str> = v["done"]
                    .as_array()
                    .map(|a| a.iter().filter_map(serde_json::Value::as_str).collect())
                    .unwrap_or_default();
                Ok(format!(
                    "Filled:\n- {}\nCheck with `fields`: pages may reformat or reject values.",
                    done.join("\n- ")
                ))
            }
            BrowserArgs::Upload { selector, file } => {
                let path = self.upload_path(&file)?;
                let el = page.find_element(selector.as_str()).await?;
                let kind = el.string_property("type").await?.unwrap_or_default();
                if !kind.eq_ignore_ascii_case("file") {
                    return Err(BrowserError::Refused(format!(
                        "`{selector}` is not a file input"
                    )));
                }
                let params = SetFileInputFilesParams::builder()
                    .file(path.to_string_lossy().into_owned())
                    .backend_node_id(el.backend_node_id)
                    .build()
                    .map_err(BrowserError::Refused)?;
                page.execute(params).await?;
                el.call_js_fn(
                    "function() { this.dispatchEvent(new Event('change', { bubbles: true })); }",
                    false,
                )
                .await?;
                Ok(format!("Put `{file}` into `{selector}`."))
            }
        }
    }
}

/// The host of `url`, lowercased, without credentials or port.
fn host_of(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host = authority.rsplit('@').next()?;
    let host = host.split(':').next()?;
    (!host.is_empty()).then_some(host)
}

/// Whether `host` is `site` or one of its subdomains.
fn on_host(host: &str, site: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let site = site.trim_start_matches('.').to_ascii_lowercase();
    host == site || host.ends_with(&format!(".{site}"))
}

impl Tool for Browser {
    const NAME: &'static str = "browser";
    type Args = BrowserArgs;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        let window = if self.config.headless {
            "The browser runs hidden: the person cannot see it or log in there, so don't offer to \
             fill in forms that need a login."
        } else {
            "The person sees the browser window and logs in there themselves when a site asks."
        };
        let uploads = if self.config.upload_dir.is_some() {
            " `upload` a file the person attached (by its file name) into a file input."
        } else {
            ""
        };
        format!(
            "Control a web browser (one tab, kept between calls). Actions: `open` a URL (returns \
             its title and text), read the current page's `text`, list its `links`, list its form \
             `fields` and buttons (each with a CSS selector), `fill` several fields at once, \
             `click` or `type` into an element by CSS selector, or save a `screenshot`.{uploads} \
             {window} It never types passwords and changes nothing on login pages."
        )
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "action": { "type": "string", "enum": ["open", "text", "links", "fields", "fill", "click", "type", "upload", "screenshot"] },
                "url": { "type": "string", "description": "For `open`." },
                "selector": { "type": "string", "description": "CSS selector, for `click`, `type` and `upload`." },
                "text": { "type": "string", "description": "For `type`." },
                "submit": { "type": "boolean", "description": "For `type`: press Enter afterwards." },
                "fields": {
                    "type": "array",
                    "description": "For `fill`: the controls to set, by the selectors `fields` listed.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "selector": { "type": "string" },
                            "value": { "type": "string", "description": "Text; an option's value or label; true/false for a checkbox." }
                        },
                        "required": ["selector", "value"]
                    }
                },
                "file": { "type": "string", "description": "For `upload`: file name of an attached document." }
            },
            "required": ["action"]
        })
    }

    fn annotations(&self) -> rig_core::completion::ToolAnnotations {
        rig_core::completion::ToolAnnotations {
            open_world_hint: Some(true),
            ..Default::default()
        }
    }

    async fn call(
        &self,
        _ctx: &mut ToolContext,
        args: Self::Args,
    ) -> Result<String, ToolExecutionError> {
        Ok(self.perform(args).await?)
    }
}

impl From<BrowserError> for ToolExecutionError {
    fn from(e: BrowserError) -> Self {
        let kind = match &e {
            BrowserError::Launch(_) | BrowserError::Io(_) => ToolErrorKind::Other,
            BrowserError::Cdp(_) | BrowserError::Refused(_) => ToolErrorKind::InvalidArgs,
        };
        ToolExecutionError::new(kind, e.to_string())
    }
}

impl Browser {
    /// Perform one action as `browser` does, with a typed error.
    pub async fn perform(&self, args: BrowserArgs) -> Result<String, BrowserError> {
        let mut guard = self.session.lock().await;
        if guard.is_none() {
            *guard = Some(self.launch().await?);
        }
        let Some(session) = guard.as_ref() else {
            return Err(BrowserError::Launch("browser session missing".to_owned()));
        };
        self.act(&session.page, args).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_actions() {
        let a: BrowserArgs =
            serde_json::from_value(json!({ "action": "type", "selector": "#q", "text": "hi" }))
                .unwrap();
        assert!(matches!(a, BrowserArgs::Type { submit: false, .. }));
        assert!(serde_json::from_value::<BrowserArgs>(json!({ "action": "fly" })).is_err());
        let f: BrowserArgs = serde_json::from_value(json!({
            "action": "fill", "fields": [{ "selector": "#a", "value": "1" }]
        }))
        .unwrap();
        assert!(matches!(f, BrowserArgs::Fill { fields } if fields.len() == 1));
    }

    #[test]
    fn tells_reading_from_changing() {
        for read in ["open", "text", "links", "fields", "screenshot"] {
            assert!(!Browser::changes_page(&json!({ "action": read })), "{read}");
        }
        for write in ["click", "type", "fill", "upload", "fly"] {
            assert!(
                Browser::changes_page(&json!({ "action": write })),
                "{write}"
            );
        }
        assert!(Browser::changes_page(&json!("garbage")));
    }

    #[test]
    fn knows_login_hosts() {
        assert_eq!(
            host_of("https://user@www.ID-Austria.gv.at:443/x?y"),
            Some("www.ID-Austria.gv.at")
        );
        assert!(on_host("www.ID-Austria.gv.at", "id-austria.gv.at"));
        assert!(on_host("id-austria.gv.at.", "id-austria.gv.at"));
        assert!(!on_host("evil-id-austria.gv.at", "id-austria.gv.at"));
        assert_eq!(host_of("about:blank"), None);
    }

    #[test]
    fn upload_stays_in_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("vertrag.pdf"), b"%PDF-").unwrap();
        let browser = Browser::new(BrowserConfig {
            upload_dir: Some(dir.path().to_owned()),
            ..BrowserConfig::default()
        });
        assert!(browser.upload_path("vertrag.pdf").is_ok());
        for bad in [
            "../vertrag.pdf",
            "/etc/passwd",
            "sub/../vertrag.pdf",
            "fehlt.pdf",
        ] {
            assert!(browser.upload_path(bad).is_err(), "{bad}");
        }
        let missing = browser.upload_path("fehlt.pdf").unwrap_err().to_string();
        assert!(missing.contains("vertrag.pdf"), "{missing}");
        assert!(Browser::default().upload_path("vertrag.pdf").is_err());
    }

    #[tokio::test]
    #[ignore = "starts a local Chromium"]
    async fn opens_a_data_page() {
        let browser = Browser::default();
        let html =
            "data:text/html,<title>T</title><a href='https://example.com'>Ex</a><input id=q>";
        let out = browser
            .perform(BrowserArgs::Open { url: html.into() })
            .await
            .unwrap();
        assert!(out.contains("Title: T"), "{out}");
        let links = browser.perform(BrowserArgs::Links).await.unwrap();
        assert!(links.contains("example.com"));
        browser
            .perform(BrowserArgs::Type {
                selector: "#q".into(),
                text: "hi".into(),
                submit: false,
            })
            .await
            .unwrap();
        browser.close().await;
    }

    #[tokio::test]
    #[ignore = "starts a local Chromium"]
    async fn two_browsers_run_at_once() {
        let (a, b) = (Browser::default(), Browser::default());
        let (ra, rb) = tokio::join!(
            a.perform(BrowserArgs::Open {
                url: "data:text/html,<title>A</title>".into()
            }),
            b.perform(BrowserArgs::Open {
                url: "data:text/html,<title>B</title>".into()
            }),
        );
        assert!(ra.unwrap().contains("Title: A"));
        assert!(rb.unwrap().contains("Title: B"));
        let profiles: Vec<PathBuf> = [&a, &b]
            .iter()
            .map(|br| {
                br.session
                    .try_lock()
                    .unwrap()
                    .as_ref()
                    .unwrap()
                    .temp_profile
                    .clone()
                    .unwrap()
            })
            .collect();
        assert_ne!(profiles[0], profiles[1]);
        a.close().await;
        b.close().await;
        assert!(!profiles[0].exists(), "the profile is removed on close");
    }

    #[tokio::test]
    #[ignore = "starts a local Chromium"]
    async fn a_slow_page_is_read_as_far_as_it_got() {
        // A server that sends the start of a page, then never finishes it.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::AsyncWriteExt;
            while let Ok((mut sock, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let _ = sock
                        .write_all(
                            b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n\
                              <title>Slow</title><p>first part</p>",
                        )
                        .await;
                    tokio::time::sleep(Duration::from_secs(60)).await;
                });
            }
        });
        let browser = Browser::new(BrowserConfig {
            page_timeout: Duration::from_secs(3),
            ..BrowserConfig::default()
        });
        let out = browser
            .perform(BrowserArgs::Open {
                url: format!("http://{addr}/"),
            })
            .await
            .unwrap();
        assert!(out.contains("did not finish loading"), "{out}");
        assert!(out.contains("first part"), "{out}");
        browser.close().await;
    }

    #[tokio::test]
    #[ignore = "starts a local Chromium"]
    async fn fills_a_form_but_no_password() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"hi").unwrap();
        let browser = Browser::new(BrowserConfig {
            upload_dir: Some(dir.path().to_owned()),
            ..BrowserConfig::default()
        });
        let html = "data:text/html,<form><label for=n>Name</label><input id=n name=n>\
            <select name=s><option value=w>Wien</option><option value=t>Tirol</option></select>\
            <input type=checkbox id=c><input type=password id=p><input type=file id=f>\
            <button type=submit>Senden</button></form>";
        browser
            .perform(BrowserArgs::Open { url: html.into() })
            .await
            .unwrap();
        let fields = browser.perform(BrowserArgs::Fields).await.unwrap();
        assert!(fields.contains("\"label\":\"Name\""), "{fields}");
        assert!(fields.contains("Senden"), "{fields}");
        let out = browser
            .perform(BrowserArgs::Fill {
                fields: vec![
                    FieldValue {
                        selector: "#n".into(),
                        value: "Ada".into(),
                    },
                    FieldValue {
                        selector: "select[name=\"s\"]".into(),
                        value: "Tirol".into(),
                    },
                    FieldValue {
                        selector: "#c".into(),
                        value: "ja".into(),
                    },
                ],
            })
            .await
            .unwrap();
        assert!(
            out.contains("Ada") && out.contains("Tirol") && out.contains("checked"),
            "{out}"
        );
        let refused = browser
            .perform(BrowserArgs::Fill {
                fields: vec![
                    FieldValue {
                        selector: "#n".into(),
                        value: "Bob".into(),
                    },
                    FieldValue {
                        selector: "#p".into(),
                        value: "x".into(),
                    },
                ],
            })
            .await
            .unwrap_err();
        assert!(refused.to_string().contains("password"), "{refused}");
        let after = browser.perform(BrowserArgs::Fields).await.unwrap();
        assert!(after.contains("\"Ada\""), "all or nothing: {after}");
        browser
            .perform(BrowserArgs::Upload {
                selector: "#f".into(),
                file: "a.txt".into(),
            })
            .await
            .unwrap();
        browser.close().await;
    }
}
