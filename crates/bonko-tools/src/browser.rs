//! `browser`: drive a local Chromium through the DevTools protocol.
//!
//! One browser and one tab are started on the first call and kept for the
//! tool's lifetime, so pages, cookies and form state carry over between
//! calls. Clones of the tool share the same session. Call
//! [`Browser::close`] to shut it down; dropping the last clone kills it.
//!
//! Each browser gets its own temporary profile folder, removed when it
//! closes, so several tools (one per conversation) can run at once. A page
//! that does not finish loading within [`BrowserConfig::page_timeout`] is
//! read as far as it got.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use chromiumoxide::Browser as Chrome;
use chromiumoxide::BrowserConfig as ChromeConfig;
use chromiumoxide::Page;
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
    /// How long loading a page, or any other DevTools call, may take. A
    /// page still loading after it is read as far as it got. Default 20 s.
    pub page_timeout: Duration,
}

impl Default for BrowserConfig {
    fn default() -> Self {
        Self {
            headless: true,
            executable: None,
            no_sandbox: false,
            screenshot_dir: std::env::temp_dir(),
            max_text: 30_000,
            page_timeout: Duration::from_secs(20),
        }
    }
}

struct Session {
    chrome: Chrome,
    page: Page,
    handler: JoinHandle<()>,
    /// The browser's own profile folder; removed when dropped, after the
    /// browser has closed.
    _profile: tempfile::TempDir,
}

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
}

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

    /// Close the browser if it is running. The next call starts a new one.
    pub async fn close(&self) {
        if let Some(mut s) = self.session.lock().await.take() {
            let _ = s.chrome.close().await;
            let _ = s.chrome.wait().await;
            s.handler.abort();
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
        let profile = tempfile::Builder::new()
            .prefix("bonko-browser-")
            .tempdir()
            .map_err(|e| BrowserError::Launch(format!("creating a profile folder: {e}")))?;
        let config = builder
            .user_data_dir(profile.path())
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
            _profile: profile,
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

    async fn act(&self, page: &Page, args: BrowserArgs) -> Result<String, BrowserError> {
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
                Ok(format!("Clicked `{selector}`. Now at {at}."))
            }
            BrowserArgs::Type {
                selector,
                text,
                submit,
            } => {
                let el = page.find_element(selector.as_str()).await?;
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
        }
    }
}

impl Tool for Browser {
    const NAME: &'static str = "browser";
    type Args = BrowserArgs;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Control a web browser (one tab, kept between calls). Actions: `open` a URL (returns its \
         title and text), read the current page's `text`, list its `links`, `click` or `type` into \
         an element by CSS selector, or save a `screenshot`. Use it to read pages that web_search \
         found or to interact with sites."
            .to_owned()
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "action": { "type": "string", "enum": ["open", "text", "links", "click", "type", "screenshot"] },
                "url": { "type": "string", "description": "For `open`." },
                "selector": { "type": "string", "description": "CSS selector, for `click` and `type`." },
                "text": { "type": "string", "description": "For `type`." },
                "submit": { "type": "boolean", "description": "For `type`: press Enter afterwards." }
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
            BrowserError::Cdp(_) => ToolErrorKind::InvalidArgs,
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
                    ._profile
                    .path()
                    .to_owned()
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
}
