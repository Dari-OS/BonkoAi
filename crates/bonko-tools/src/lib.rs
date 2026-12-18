//! Rig tools for BonkoAi agents. Each tool sits behind a Cargo feature of the
//! same name, all on by default:
//!
//! | Feature      | Tool                          | Name         |
//! |--------------|-------------------------------|--------------|
//! | `fs`         | [`ReadFile`]                  | `read_file`  |
//! | `web-search` | [`WebSearch`] (+ [`TavilySearch`], [`BraveSearch`]) | `web_search` |
//! | `browser`    | [`Browser`]                   | `browser`    |
//! | `js`         | [`RunJs`]                     | `run_js`     |
//!
//! Every tool implements [`rig_core::tool::Tool`], so it can be added to any
//! rig agent as well as to a `bonko_agent::GraphAgent`.

#[cfg(feature = "browser")]
pub mod browser;
#[cfg(feature = "fs")]
pub mod fs;
#[cfg(feature = "js")]
pub mod js;
#[cfg(feature = "web-search")]
pub mod web_search;

#[cfg(feature = "browser")]
pub use browser::{Browser, BrowserConfig};
#[cfg(feature = "fs")]
pub use fs::ReadFile;
#[cfg(feature = "js")]
pub use js::RunJs;
#[cfg(feature = "web-search")]
pub use web_search::{BraveSearch, SearchBackend, SearchResult, TavilySearch, WebSearch};

/// Cut `text` to at most `max` bytes on a character boundary, saying how much
/// was dropped.
#[allow(dead_code)]
pub(crate) fn truncate(mut text: String, max: usize) -> String {
    if text.len() <= max {
        return text;
    }
    let total = text.len();
    let mut cut = max;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    text.truncate(cut);
    text.push_str(&format!("\n[... truncated: showed {cut} of {total} bytes]"));
    text
}

#[allow(dead_code)]
pub(crate) fn read_only() -> rig_core::completion::ToolAnnotations {
    rig_core::completion::ToolAnnotations {
        read_only_hint: Some(true),
        ..Default::default()
    }
}
