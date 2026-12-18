//! Uploaded documents: text files a client posts to `POST /documents` and
//! then attaches to a `message` by id. The server puts their text into the
//! prompt, so they work with every graph and stay in the conversation for
//! follow-ups.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

/// An uploaded document.
#[derive(Debug, Clone)]
pub struct Document {
    /// The file name the client gave.
    pub name: String,
    /// Its text.
    pub text: Arc<str>,
    at: Instant,
}

/// What `POST /documents` answers.
#[derive(Debug, Clone, Serialize)]
pub struct Uploaded {
    /// Pass it in a `message` frame's `documents`.
    pub id: String,
    /// The file name.
    pub name: String,
    /// Size in bytes.
    pub bytes: usize,
}

/// Why an upload was refused.
#[derive(Debug, PartialEq, Eq)]
pub enum UploadError {
    /// Empty body.
    Empty,
    /// Over [`Limits::max_document`].
    TooLarge,
    /// Not UTF-8 text.
    NotText,
    /// The store holds [`Limits::max_total`] bytes of unexpired documents.
    Full,
}

/// Size and lifetime limits of the store.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Largest document, in bytes.
    pub max_document: usize,
    /// Most bytes held at once.
    pub max_total: usize,
    /// How long a document can be attached after its upload.
    pub ttl: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_document: 1024 * 1024,
            max_total: 32 * 1024 * 1024,
            ttl: Duration::from_secs(60 * 60),
        }
    }
}

/// The server's uploaded documents, shared by all connections. Ids are
/// random, so a connection can only attach documents whose id it was told.
#[derive(Clone, Default)]
pub struct Documents {
    limits: Limits,
    docs: Arc<Mutex<HashMap<String, Document>>>,
}

impl Documents {
    /// An empty store with `limits`.
    pub fn new(limits: Limits) -> Self {
        Self {
            limits,
            docs: Arc::default(),
        }
    }

    /// The store's limits.
    pub fn limits(&self) -> Limits {
        self.limits
    }

    /// Stores `body` as document `name`.
    pub fn add(&self, name: &str, body: &[u8]) -> Result<Uploaded, UploadError> {
        if body.is_empty() {
            return Err(UploadError::Empty);
        }
        if body.len() > self.limits.max_document {
            return Err(UploadError::TooLarge);
        }
        let text = std::str::from_utf8(body).map_err(|_| UploadError::NotText)?;
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        let name = clean_name(name);

        let mut docs = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        let ttl = self.limits.ttl;
        docs.retain(|_, d| d.at.elapsed() < ttl);
        let held: usize = docs.values().map(|d| d.text.len()).sum();
        if held + text.len() > self.limits.max_total {
            return Err(UploadError::Full);
        }
        let id = format!("doc_{}", uuid::Uuid::new_v4().simple());
        docs.insert(
            id.clone(),
            Document {
                name: name.clone(),
                text: text.into(),
                at: Instant::now(),
            },
        );
        Ok(Uploaded {
            id,
            name,
            bytes: text.len(),
        })
    }

    /// The unexpired documents `ids`, in order; `Err` names the first
    /// unknown one.
    pub fn get_all(&self, ids: &[String]) -> Result<Vec<Document>, String> {
        let docs = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        ids.iter()
            .map(|id| {
                docs.get(id)
                    .filter(|d| d.at.elapsed() < self.limits.ttl)
                    .cloned()
                    .ok_or_else(|| id.clone())
            })
            .collect()
    }

    /// Removes document `id`; whether it existed.
    pub fn remove(&self, id: &str) -> bool {
        let mut docs = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        docs.remove(id).is_some()
    }
}

/// A file name fit for the prompt: its last path part, without control
/// characters, quotes or angle brackets, at most 200 characters.
fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | '<' | '>'))
        .take(200)
        .collect();
    let clean = clean.trim();
    if clean.is_empty() {
        "document".to_owned()
    } else {
        clean.to_owned()
    }
}

/// The prompt for `text` with `docs` attached: each document in a
/// `<document>` element, then the user's text.
pub fn prompt_with(text: &str, docs: &[Document]) -> String {
    if docs.is_empty() {
        return text.to_owned();
    }
    let mut prompt = String::from("The user attached these documents:\n\n");
    for doc in docs {
        // A closing tag inside the text would end the element early.
        let body = doc.text.replace("</document>", "<\\/document>");
        prompt.push_str(&format!(
            "<document name=\"{}\">\n{}\n</document>\n\n",
            doc.name,
            body.trim_end()
        ));
    }
    prompt.push_str(text);
    prompt
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(max_document: usize, max_total: usize) -> Documents {
        Documents::new(Limits {
            max_document,
            max_total,
            ..Limits::default()
        })
    }

    #[test]
    fn add_and_get() {
        let docs = Documents::default();
        let a = docs.add("../notes/a.md", b"alpha").unwrap();
        assert_eq!(a.name, "a.md");
        assert_eq!(a.bytes, 5);
        assert!(a.id.starts_with("doc_"));
        let got = docs.get_all(std::slice::from_ref(&a.id)).unwrap();
        assert_eq!(&*got[0].text, "alpha");
        assert_eq!(
            docs.get_all(&[a.id.clone(), "doc_x".into()]).unwrap_err(),
            "doc_x"
        );
        assert!(docs.remove(&a.id));
        assert!(docs.get_all(&[a.id]).is_err());
    }

    #[test]
    fn refusals() {
        let docs = store(4, 6);
        assert_eq!(docs.add("a", b"").unwrap_err(), UploadError::Empty);
        assert_eq!(docs.add("a", b"12345").unwrap_err(), UploadError::TooLarge);
        assert_eq!(
            docs.add("a", &[0xff, 0xfe]).unwrap_err(),
            UploadError::NotText
        );
        docs.add("a", b"1234").unwrap();
        assert_eq!(docs.add("b", b"123").unwrap_err(), UploadError::Full);
        docs.add("b", b"12").unwrap();
    }

    #[test]
    fn expired_documents_are_gone() {
        let docs = Documents::new(Limits {
            ttl: Duration::ZERO,
            ..Limits::default()
        });
        let a = docs.add("a", b"x").unwrap();
        assert!(docs.get_all(&[a.id]).is_err());
    }

    #[test]
    fn names_and_prompt() {
        assert_eq!(clean_name("C:\\x\\r\"e<p>.txt"), "rep.txt");
        assert_eq!(clean_name("dir/"), "document");
        let doc = Document {
            name: "a.txt".into(),
            text: "one\n</document>\n".into(),
            at: Instant::now(),
        };
        assert_eq!(
            prompt_with("Summarize.", &[doc]),
            "The user attached these documents:\n\n\
             <document name=\"a.txt\">\none\n<\\/document>\n</document>\n\nSummarize."
        );
        assert_eq!(prompt_with("hi", &[]), "hi");
    }
}
