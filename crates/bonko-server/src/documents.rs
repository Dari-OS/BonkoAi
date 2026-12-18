//! Uploaded documents: text files, PDFs and images a client posts to
//! `POST /documents` and then attaches to a `message` by id. A PDF is
//! stored as the text extracted from it. Text goes into the prompt; images
//! go to the model as image parts of the same user message. Either way they
//! stay in the conversation for follow-ups.
//!
//! A PDF's original bytes are kept too, so the agent's browser can upload
//! the file itself (see [`Document::file`]).

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bonko_agent::message::{DocumentSourceKind, Image, ImageMediaType, Message, UserContent};
use serde::Serialize;

use crate::accounts::UserId;

/// An uploaded document.
#[derive(Debug, Clone)]
pub struct Document {
    /// The file name the client gave.
    pub name: String,
    /// What it holds.
    pub content: Content,
    /// The uploaded bytes, when they differ from the content (a PDF's).
    original: Option<Arc<[u8]>>,
    owner: UserId,
    at: Instant,
}

impl Document {
    /// The file as uploaded, for putting it into a website's upload field.
    pub fn file(&self) -> Cow<'_, [u8]> {
        match (&self.original, &self.content) {
            (Some(bytes), _) => Cow::Borrowed(bytes),
            (None, Content::Text(text)) => Cow::Borrowed(text.as_bytes()),
            (None, Content::Image { bytes, .. }) => Cow::Borrowed(bytes),
        }
    }

    /// Bytes this document holds in the store.
    fn held(&self) -> usize {
        self.content.len() + self.original.as_ref().map_or(0, |b| b.len())
    }
}

/// What a document holds.
#[derive(Debug, Clone)]
pub enum Content {
    /// Text: a text file's, or a PDF's extracted text.
    Text(Arc<str>),
    /// An image, sent to the model as is.
    Image {
        /// The file's bytes.
        bytes: Arc<[u8]>,
        /// PNG or JPEG.
        media_type: ImageMediaType,
    },
}

impl Content {
    /// Stored size in bytes.
    pub fn len(&self) -> usize {
        match self {
            Self::Text(text) => text.len(),
            Self::Image { bytes, .. } => bytes.len(),
        }
    }

    /// Whether nothing is stored.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The text, for a text document.
    pub fn as_text(&self) -> Option<&str> {
        match self {
            Self::Text(text) => Some(text),
            Self::Image { .. } => None,
        }
    }
}

/// What `POST /documents` answers.
#[derive(Debug, Clone, Serialize)]
pub struct Uploaded {
    /// Pass it in a `message` frame's `documents`.
    pub id: String,
    /// The file name.
    pub name: String,
    /// `text`, `pdf` or `image`.
    pub format: Format,
    /// Stored size in bytes: of the text (for a PDF, its extracted text) or
    /// the image.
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
    /// A PNG or JPEG image.
    Image,
}

/// Why an upload was refused.
#[derive(Debug, PartialEq, Eq)]
pub enum UploadError {
    /// Empty body.
    Empty,
    /// The text is over [`Limits::max_document`].
    TooLarge,
    /// Not UTF-8 text, a PDF, or an image type the model reads.
    Unsupported(String),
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
    /// Largest upload body, in bytes, so also the largest image. PDFs are
    /// much larger than their text.
    pub max_upload: usize,
    /// Most bytes held at once: texts, images, and the PDFs as uploaded.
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

/// The server's uploaded documents, shared by all connections. Each belongs
/// to the user who uploaded it: other users can neither attach nor delete it.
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

    /// Stores `body` (text, PDF or image) as document `name`. Reading a
    /// large PDF takes a while: call it off the async runtime.
    pub fn add(&self, owner: UserId, name: &str, body: &[u8]) -> Result<Uploaded, UploadError> {
        if body.len() > self.limits.max_upload {
            return Err(UploadError::TooLarge);
        }
        let (content, format) = decode(body)?;
        let original = (format == Format::Pdf).then(|| Arc::from(body));
        self.insert(owner, name, content, format, original)
    }

    /// Stores `content` as `owner`'s document `name`.
    pub fn add_content(
        &self,
        owner: UserId,
        name: &str,
        content: Content,
        format: Format,
    ) -> Result<Uploaded, UploadError> {
        self.insert(owner, name, content, format, None)
    }

    fn insert(
        &self,
        owner: UserId,
        name: &str,
        content: Content,
        format: Format,
        original: Option<Arc<[u8]>>,
    ) -> Result<Uploaded, UploadError> {
        match &content {
            Content::Text(text) if text.trim().is_empty() => return Err(UploadError::Empty),
            Content::Text(text) if text.len() > self.limits.max_document => {
                return Err(UploadError::TooLarge);
            }
            Content::Image { bytes, .. } if bytes.len() > self.limits.max_upload => {
                return Err(UploadError::TooLarge);
            }
            _ => {}
        }
        let name = clean_name(name);
        let size = content.len();
        let held_here = size + original.as_ref().map_or(0, |b| b.len());

        let mut docs = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        let ttl = self.limits.ttl;
        docs.retain(|_, d| d.at.elapsed() < ttl);
        let held: usize = docs.values().map(Document::held).sum();
        if held + held_here > self.limits.max_total {
            return Err(UploadError::Full);
        }
        let id = format!("doc_{}", uuid::Uuid::new_v4().simple());
        docs.insert(
            id.clone(),
            Document {
                name: name.clone(),
                content,
                original,
                owner,
                at: Instant::now(),
            },
        );
        Ok(Uploaded {
            id,
            name,
            format,
            bytes: size,
        })
    }

    /// `owner`'s unexpired documents `ids`, in order; `Err` names the first
    /// unknown one.
    pub fn get_all(&self, owner: UserId, ids: &[String]) -> Result<Vec<Document>, String> {
        let docs = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        ids.iter()
            .map(|id| {
                docs.get(id)
                    .filter(|d| d.owner == owner && d.at.elapsed() < self.limits.ttl)
                    .cloned()
                    .ok_or_else(|| id.clone())
            })
            .collect()
    }

    /// Removes `owner`'s document `id`; whether it existed.
    pub fn remove(&self, owner: UserId, id: &str) -> bool {
        let mut docs = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        if docs.get(id).is_some_and(|d| d.owner == owner) {
            docs.remove(id);
            true
        } else {
            false
        }
    }
}

/// Whether `body` is a PDF: `%PDF-` within its first kilobyte, as readers
/// accept.
pub fn is_pdf(body: &[u8]) -> bool {
    body[..body.len().min(1024)]
        .windows(5)
        .any(|w| w == b"%PDF-")
}

/// What `body` holds: a PNG or JPEG image as is, a PDF's extracted text,
/// UTF-8 text without a byte-order mark.
pub fn decode(body: &[u8]) -> Result<(Content, Format), UploadError> {
    if body.is_empty() {
        return Err(UploadError::Empty);
    }
    match ImageMediaType::sniff(body) {
        Some(media_type @ (ImageMediaType::PNG | ImageMediaType::JPEG)) => {
            let content = Content::Image {
                bytes: body.into(),
                media_type,
            };
            return Ok((content, Format::Image));
        }
        Some(other) => {
            return Err(UploadError::Unsupported(format!(
                "{} images are not supported; Grok reads PNG and JPEG",
                other.extension().to_uppercase()
            )));
        }
        None => {}
    }
    if is_pdf(body) {
        return pdf_text(body).map(|t| (Content::Text(t.into()), Format::Pdf));
    }
    let text = std::str::from_utf8(body).map_err(|_| {
        UploadError::Unsupported(
            "only UTF-8 text, PDF, PNG and JPEG documents are supported".to_owned(),
        )
    })?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    Ok((Content::Text(text.into()), Format::Text))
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
    if clean.is_empty() || clean == "." || clean == ".." {
        "document".to_owned()
    } else {
        clean.to_owned()
    }
}

/// The user message for `text` with `docs` attached: each image as an image
/// part after a line naming it, then one text part with each text document
/// in a `<document>` element and the user's text.
pub fn message_with(text: &str, docs: &[Document]) -> Message {
    let mut parts = Vec::new();
    for doc in docs {
        if let Content::Image { bytes, media_type } = &doc.content {
            parts.push(UserContent::text(format!(
                "The user attached the image \"{}\":",
                doc.name
            )));
            parts.push(UserContent::Image(Image {
                data: DocumentSourceKind::Raw(bytes.to_vec()),
                media_type: Some(media_type.clone()),
                ..Image::default()
            }));
        }
    }
    let texts: Vec<&Document> = docs
        .iter()
        .filter(|d| d.content.as_text().is_some())
        .collect();
    let prompt = prompt_with(text, &texts);
    if parts.is_empty() {
        return Message::user(prompt);
    }
    parts.push(UserContent::text(prompt));
    Message::User { content: parts }
}

/// `text` after the text documents `docs`, each in a `<document>` element.
fn prompt_with(text: &str, docs: &[&Document]) -> String {
    if docs.is_empty() {
        return text.to_owned();
    }
    let mut prompt = String::from("The user attached these documents:\n\n");
    for doc in docs {
        let body = doc.content.as_text().unwrap_or_default();
        // A closing tag inside the text would end the element early.
        let body = body.replace("</document>", "<\\/document>");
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
        let a = docs.add(1, "../notes/a.md", b"alpha").unwrap();
        assert_eq!(a.name, "a.md");
        assert_eq!(a.bytes, 5);
        assert!(a.id.starts_with("doc_"));
        let got = docs.get_all(1, std::slice::from_ref(&a.id)).unwrap();
        assert_eq!(got[0].content.as_text(), Some("alpha"));
        assert_eq!(
            docs.get_all(1, &[a.id.clone(), "doc_x".into()])
                .unwrap_err(),
            "doc_x"
        );
        // Another user cannot attach or delete it.
        assert!(docs.get_all(2, std::slice::from_ref(&a.id)).is_err());
        assert!(!docs.remove(2, &a.id));
        assert!(docs.remove(1, &a.id));
        assert!(docs.get_all(1, &[a.id]).is_err());
    }

    #[test]
    fn refusals() {
        let docs = store(4, 6);
        assert_eq!(docs.add(1, "a", b"").unwrap_err(), UploadError::Empty);
        assert_eq!(docs.add(1, "a", b"  \n").unwrap_err(), UploadError::Empty);
        assert_eq!(
            docs.add(1, "a", b"12345").unwrap_err(),
            UploadError::TooLarge
        );
        assert!(matches!(
            docs.add(1, "a", &[0xff, 0xfe]),
            Err(UploadError::Unsupported(_))
        ));
        docs.add(1, "a", b"1234").unwrap();
        assert_eq!(docs.add(1, "b", b"123").unwrap_err(), UploadError::Full);
        docs.add(1, "b", b"12").unwrap();
    }

    #[test]
    fn expired_documents_are_gone() {
        let docs = Documents::new(Limits {
            ttl: Duration::ZERO,
            ..Limits::default()
        });
        let a = docs.add(1, "a", b"x").unwrap();
        assert!(docs.get_all(1, &[a.id]).is_err());
    }

    #[test]
    fn pdfs_become_text() {
        let docs = Documents::default();
        let up = docs
            .add(1, "q3.pdf", &test_pdf("Revenue grew 12 percent"))
            .unwrap();
        assert_eq!(up.format, Format::Pdf);
        let got = docs.get_all(1, &[up.id]).unwrap();
        let text = got[0].content.as_text().unwrap();
        assert!(text.contains("Revenue grew 12 percent"), "{text:?}");

        assert!(matches!(
            docs.add(1, "bad.pdf", b"%PDF-1.4 garbage"),
            Err(UploadError::Unreadable(_))
        ));
        assert!(matches!(
            docs.add(1, "scan.pdf", &test_pdf("")),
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
            content: Content::Text("one\n</document>\n".into()),
            original: None,
            owner: 1,
            at: Instant::now(),
        };
        assert_eq!(
            message_with("Summarize.", &[doc]),
            Message::user(
                "The user attached these documents:\n\n\
                 <document name=\"a.txt\">\none\n<\\/document>\n</document>\n\nSummarize."
            )
        );
        assert_eq!(message_with("hi", &[]), Message::user("hi"));
    }

    #[test]
    fn images_become_image_parts() {
        let docs = Documents::default();
        let png = b"\x89PNG\r\n\x1a\nrest".to_vec();
        let up = docs.add(1, "shot.png", &png).unwrap();
        assert_eq!(up.format, Format::Image);
        assert!(matches!(
            docs.add(1, "a.gif", b"GIF89a"),
            Err(UploadError::Unsupported(m)) if m.contains("GIF")
        ));
        assert_eq!(up.bytes, png.len());
        let note = docs.add(1, "n.txt", b"note").unwrap();

        let attached = docs.get_all(1, &[up.id, note.id]).unwrap();
        let Message::User { content } = message_with("What is shown?", &attached) else {
            panic!("not a user message");
        };
        assert_eq!(content.len(), 3);
        assert_eq!(
            content[0].as_text(),
            Some("The user attached the image \"shot.png\":")
        );
        let UserContent::Image(image) = &content[1] else {
            panic!("{:?}", content[1]);
        };
        assert_eq!(image.data, DocumentSourceKind::Raw(png));
        assert_eq!(image.media_type, Some(ImageMediaType::PNG));
        let text = content[2].as_text().unwrap();
        assert!(text.contains("<document name=\"n.txt\">\nnote"), "{text}");
        assert!(text.ends_with("What is shown?"), "{text}");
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
