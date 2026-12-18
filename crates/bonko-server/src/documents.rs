//! Uploaded documents: text files and PDFs a client posts to
//! `POST /documents` and then attaches to a `message` by id. A PDF is
//! stored as the text extracted from it. The server puts their text into the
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
    /// `text` or `pdf`.
    pub format: Format,
    /// Size of the stored text in bytes (for a PDF, of its extracted text).
    pub bytes: usize,
}

/// What kind of file was uploaded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Format {
    /// UTF-8 text.
    Text,
    /// A PDF.
    Pdf,
}

/// Why an upload was refused.
#[derive(Debug, PartialEq, Eq)]
pub enum UploadError {
    /// Empty body.
    Empty,
    /// The text is over [`Limits::max_document`].
    TooLarge,
    /// Neither UTF-8 text nor a PDF.
    NotText,
    /// A PDF whose text could not be read: broken, encrypted, or scanned
    /// pages without a text layer.
    Unreadable(String),
    /// The store holds [`Limits::max_total`] bytes of unexpired documents.
    Full,
}

/// Size and lifetime limits of the store.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Largest document text, in bytes (for a PDF, its extracted text).
    pub max_document: usize,
    /// Largest upload body, in bytes. PDFs are much larger than their text.
    pub max_upload: usize,
    /// Most bytes held at once.
    pub max_total: usize,
    /// How long a document can be attached after its upload.
    pub ttl: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_document: 1024 * 1024,
            max_upload: 16 * 1024 * 1024,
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

    /// Stores `body` (text or PDF) as document `name`. Reading a large PDF
    /// takes a while: call it off the async runtime.
    pub fn add(&self, name: &str, body: &[u8]) -> Result<Uploaded, UploadError> {
        if body.len() > self.limits.max_upload {
            return Err(UploadError::TooLarge);
        }
        let (text, format) = to_text(body)?;
        self.add_text(name, &text, format)
    }

    /// Stores `text` as document `name`.
    pub fn add_text(
        &self,
        name: &str,
        text: &str,
        format: Format,
    ) -> Result<Uploaded, UploadError> {
        if text.trim().is_empty() {
            return Err(UploadError::Empty);
        }
        if text.len() > self.limits.max_document {
            return Err(UploadError::TooLarge);
        }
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
            format,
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

/// Whether `body` is a PDF: `%PDF-` within its first kilobyte, as readers
/// accept.
pub fn is_pdf(body: &[u8]) -> bool {
    body[..body.len().min(1024)]
        .windows(5)
        .any(|w| w == b"%PDF-")
}

/// The text of `body`: UTF-8 text as is (without a byte-order mark), a PDF's
/// extracted text.
pub fn to_text(body: &[u8]) -> Result<(String, Format), UploadError> {
    if body.is_empty() {
        return Err(UploadError::Empty);
    }
    if is_pdf(body) {
        return pdf_text(body).map(|t| (t, Format::Pdf));
    }
    let text = std::str::from_utf8(body).map_err(|_| UploadError::NotText)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    Ok((text.to_owned(), Format::Text))
}

fn pdf_text(body: &[u8]) -> Result<String, UploadError> {
    // The extractor panics on some malformed files.
    let extracted = std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem(body));
    let raw = match extracted {
        Ok(Ok(text)) => text,
        Ok(Err(e)) => {
            return Err(UploadError::Unreadable(format!(
                "the PDF could not be read: {e}"
            )));
        }
        Err(_) => {
            return Err(UploadError::Unreadable(
                "the PDF could not be read".to_owned(),
            ));
        }
    };
    let text = tidy(&raw);
    if text.is_empty() {
        return Err(UploadError::Unreadable(
            "the PDF has no text layer (scanned pages need OCR first)".to_owned(),
        ));
    }
    Ok(text)
}

/// Extracted text without trailing spaces or runs of more than one blank
/// line.
fn tidy(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut blanks = 0;
    for line in raw.lines() {
        let line = line.trim_end();
        if line.is_empty() {
            blanks += 1;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if blanks > 0 { "\n\n" } else { "\n" });
        }
        blanks = 0;
        out.push_str(line);
    }
    out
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
            max_upload: max_document,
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
        assert_eq!(docs.add("a", b"  \n").unwrap_err(), UploadError::Empty);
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
    fn pdfs_become_text() {
        let docs = Documents::default();
        let up = docs
            .add("q3.pdf", &test_pdf("Revenue grew 12 percent"))
            .unwrap();
        assert_eq!(up.format, Format::Pdf);
        let text = &docs.get_all(&[up.id]).unwrap()[0].text;
        assert!(text.contains("Revenue grew 12 percent"), "{text:?}");

        assert!(matches!(
            docs.add("bad.pdf", b"%PDF-1.4 garbage"),
            Err(UploadError::Unreadable(_))
        ));
        assert!(matches!(
            docs.add("scan.pdf", &test_pdf("")),
            Err(UploadError::Unreadable(_))
        ));
    }

    #[test]
    fn tidies_extracted_text() {
        assert_eq!(tidy("\n\n a  \nb\n\n\n\nc \n\n"), " a\nb\n\nc");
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

    /// A one-page PDF showing `line` in Helvetica.
    pub(crate) fn test_pdf(line: &str) -> Vec<u8> {
        let content = if line.is_empty() {
            String::new()
        } else {
            format!("BT /F1 12 Tf 72 720 Td ({line}) Tj ET")
        };
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] \
             /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"
                .to_owned(),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned(),
            format!(
                "<< /Length {} >>\nstream\n{content}\nendstream",
                content.len()
            ),
        ];
        let mut pdf = b"%PDF-1.4\n".to_vec();
        let mut offsets = Vec::new();
        for (i, obj) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.extend_from_slice(format!("{} 0 obj\n{obj}\nendobj\n", i + 1).as_bytes());
        }
        let xref = pdf.len();
        let mut tail = format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
        for off in offsets {
            tail.push_str(&format!("{off:010} 00000 n \n"));
        }
        tail.push_str(&format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        ));
        pdf.extend_from_slice(tail.as_bytes());
        pdf
    }
}
