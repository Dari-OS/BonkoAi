//! `read_file`: read a text file inside a fixed root folder.

use std::path::{Path, PathBuf};

use rig_core::tool::{Tool, ToolContext, ToolErrorKind, ToolExecutionError};
use serde::Deserialize;
use serde_json::json;

/// Reads text files under one root folder. Paths that resolve outside the
/// root, including through `..` or symlinks, are refused.
#[derive(Debug, Clone)]
pub struct ReadFile {
    root: PathBuf,
    max_bytes: usize,
}

impl ReadFile {
    /// Default cap on the text returned per call.
    pub const DEFAULT_MAX_BYTES: usize = 100_000;

    /// A reader rooted at `root`, which must exist.
    pub fn new(root: impl AsRef<Path>) -> std::io::Result<Self> {
        Ok(Self {
            root: root.as_ref().canonicalize()?,
            max_bytes: Self::DEFAULT_MAX_BYTES,
        })
    }

    /// Cap the text returned per call.
    pub fn max_bytes(mut self, max_bytes: usize) -> Self {
        self.max_bytes = max_bytes;
        self
    }

    /// The resolved root folder.
    pub fn root(&self) -> &Path {
        &self.root
    }

    fn resolve(&self, path: &str) -> Result<PathBuf, ReadFileError> {
        let joined = self.root.join(path);
        let resolved = joined.canonicalize().map_err(|e| ReadFileError::Io {
            path: path.to_owned(),
            source: e,
        })?;
        if !resolved.starts_with(&self.root) {
            return Err(ReadFileError::OutsideRoot(path.to_owned()));
        }
        Ok(resolved)
    }
}

/// Arguments of `read_file`.
#[derive(Debug, Deserialize)]
pub struct ReadFileArgs {
    /// Path relative to the root folder.
    pub path: String,
    /// First line to return, counted from 1.
    #[serde(default)]
    pub offset: Option<usize>,
    /// Most lines to return.
    #[serde(default)]
    pub limit: Option<usize>,
}

/// Why `read_file` failed.
#[derive(Debug, thiserror::Error)]
pub enum ReadFileError {
    /// The path leaves the root folder.
    #[error("`{0}` is outside the allowed folder")]
    OutsideRoot(String),
    /// The file could not be opened or read.
    #[error("cannot read `{path}`: {source}")]
    Io {
        /// The requested path.
        path: String,
        /// The underlying error.
        source: std::io::Error,
    },
    /// The file is not UTF-8 text.
    #[error("`{0}` is not a UTF-8 text file")]
    NotText(String),
}

impl Tool for ReadFile {
    const NAME: &'static str = "read_file";
    type Args = ReadFileArgs;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Read a UTF-8 text file from the workspace folder. Paths are relative to that folder. \
         Use `offset` (1-based line) and `limit` to read part of a long file."
            .to_owned()
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "path": { "type": "string", "description": "File path relative to the workspace folder." },
                "offset": { "type": "integer", "minimum": 1, "description": "First line to return (1-based)." },
                "limit": { "type": "integer", "minimum": 1, "description": "Most lines to return." }
            },
            "required": ["path"]
        })
    }

    fn annotations(&self) -> rig_core::completion::ToolAnnotations {
        crate::read_only()
    }

    async fn call(
        &self,
        _ctx: &mut ToolContext,
        args: Self::Args,
    ) -> Result<String, ToolExecutionError> {
        Ok(self.read(args).await?)
    }
}

impl From<ReadFileError> for ToolExecutionError {
    fn from(e: ReadFileError) -> Self {
        let kind = match &e {
            ReadFileError::OutsideRoot(_) => ToolErrorKind::PermissionDenied,
            ReadFileError::Io { source, .. } if source.kind() == std::io::ErrorKind::NotFound => {
                ToolErrorKind::NotFound
            }
            ReadFileError::Io { .. } | ReadFileError::NotText(_) => ToolErrorKind::InvalidArgs,
        };
        ToolExecutionError::new(kind, e.to_string())
    }
}

impl ReadFile {
    /// Read as `read_file` does, with a typed error.
    pub async fn read(&self, args: ReadFileArgs) -> Result<String, ReadFileError> {
        let resolved = self.resolve(&args.path)?;
        let bytes = tokio::fs::read(&resolved)
            .await
            .map_err(|e| ReadFileError::Io {
                path: args.path.clone(),
                source: e,
            })?;
        let text =
            String::from_utf8(bytes).map_err(|_| ReadFileError::NotText(args.path.clone()))?;

        let text = if args.offset.is_some() || args.limit.is_some() {
            let skip = args.offset.unwrap_or(1).saturating_sub(1);
            let take = args.limit.unwrap_or(usize::MAX);
            text.lines()
                .skip(skip)
                .take(take)
                .collect::<Vec<_>>()
                .join("\n")
        } else {
            text
        };
        Ok(crate::truncate(text, self.max_bytes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn read(tool: &ReadFile, args: serde_json::Value) -> Result<String, ReadFileError> {
        tool.read(serde_json::from_value(args).unwrap()).await
    }

    #[tokio::test]
    async fn reads_and_slices() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "one\ntwo\nthree\n").unwrap();
        let tool = ReadFile::new(dir.path()).unwrap();
        assert_eq!(
            read(&tool, json!({ "path": "a.txt" })).await.unwrap(),
            "one\ntwo\nthree\n"
        );
        assert_eq!(
            read(&tool, json!({ "path": "a.txt", "offset": 2, "limit": 1 }))
                .await
                .unwrap(),
            "two"
        );
    }

    #[tokio::test]
    async fn refuses_escape() {
        let outer = tempfile::tempdir().unwrap();
        std::fs::create_dir(outer.path().join("root")).unwrap();
        std::fs::write(outer.path().join("secret.txt"), "x").unwrap();
        let tool = ReadFile::new(outer.path().join("root")).unwrap();
        let err = read(&tool, json!({ "path": "../secret.txt" }))
            .await
            .unwrap_err();
        assert!(matches!(err, ReadFileError::OutsideRoot(_)));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refuses_symlink_escape() {
        let outer = tempfile::tempdir().unwrap();
        std::fs::create_dir(outer.path().join("root")).unwrap();
        std::fs::write(outer.path().join("secret.txt"), "x").unwrap();
        std::os::unix::fs::symlink(
            outer.path().join("secret.txt"),
            outer.path().join("root/link"),
        )
        .unwrap();
        let tool = ReadFile::new(outer.path().join("root")).unwrap();
        assert!(matches!(
            read(&tool, json!({ "path": "link" })).await,
            Err(ReadFileError::OutsideRoot(_))
        ));
    }

    #[tokio::test]
    async fn truncates_long_files() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("big.txt"), "x".repeat(50)).unwrap();
        let tool = ReadFile::new(dir.path()).unwrap().max_bytes(10);
        let out = read(&tool, json!({ "path": "big.txt" })).await.unwrap();
        assert!(out.starts_with("xxxxxxxxxx\n[... truncated: showed 10 of 50 bytes]"));
    }
}
