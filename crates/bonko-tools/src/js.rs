//! `run_js`: run JavaScript in an embedded QuickJS sandbox.
//!
//! The sandbox has the language's built-ins only: no file system, network,
//! timers or modules. Each call gets a fresh runtime with a memory limit and a
//! wall-clock timeout. `console.log` (and `info`, `warn`, `error`) output is
//! captured. If the code's value is a promise, it is awaited.

use std::cell::RefCell;
use std::rc::Rc;
use std::time::{Duration, Instant};

use rig_core::tool::{Tool, ToolContext, ToolErrorKind, ToolExecutionError};
use rquickjs::function::Rest;
use rquickjs::{Coerced, Context, Ctx, Function, Object, Runtime, Value};
use serde::{Deserialize, Serialize};
use serde_json::json;

/// Runs JavaScript in a fresh, limited QuickJS runtime per call.
#[derive(Debug, Clone)]
pub struct RunJs {
    timeout: Duration,
    memory_limit: usize,
    max_output: usize,
}

impl Default for RunJs {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(5),
            memory_limit: 64 * 1024 * 1024,
            max_output: 50_000,
        }
    }
}

impl RunJs {
    /// A sandbox with a 5 s timeout and a 64 MiB memory limit.
    pub fn new() -> Self {
        Self::default()
    }

    /// Wall-clock limit per call.
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// Heap limit per call, in bytes.
    pub fn memory_limit(mut self, bytes: usize) -> Self {
        self.memory_limit = bytes;
        self
    }

    /// Cap on the console text and result returned, in bytes each.
    pub fn max_output(mut self, bytes: usize) -> Self {
        self.max_output = bytes;
        self
    }
}

/// Arguments of `run_js`.
#[derive(Debug, Deserialize)]
pub struct RunJsArgs {
    /// The script. Its last expression is the result.
    pub code: String,
}

/// What a script produced. A script that throws or times out still returns
/// this, with `error` set, so the model can read it and fix the code.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunJsOutput {
    /// The last expression's value as JSON, or `undefined`.
    pub result: String,
    /// Captured console lines.
    pub console: String,
    /// The thrown error or limit hit, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// The sandbox itself failed (not the script).
#[derive(Debug, thiserror::Error)]
#[error("JavaScript sandbox failed: {0}")]
pub struct RunJsError(String);

impl Tool for RunJs {
    const NAME: &'static str = "run_js";
    type Args = RunJsArgs;
    type Output = RunJsOutput;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        format!(
            "Run JavaScript (ES2023) in a sandbox and return the value of the last expression as \
             JSON plus anything written with console.log. Good for calculations and data \
             transformation. There is no file system, network, timers, require or import. \
             Limits: {} s, {} MiB.",
            self.timeout.as_secs_f32(),
            self.memory_limit / (1024 * 1024)
        )
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "code": { "type": "string", "description": "JavaScript source. The last expression is the result." }
            },
            "required": ["code"]
        })
    }

    fn annotations(&self) -> rig_core::completion::ToolAnnotations {
        crate::read_only()
    }

    async fn call(
        &self,
        _ctx: &mut ToolContext,
        args: Self::Args,
    ) -> Result<RunJsOutput, ToolExecutionError> {
        let this = self.clone();
        tokio::task::spawn_blocking(move || this.run(&args.code))
            .await
            .map_err(|e| RunJsError(e.to_string()))?
            .map_err(Into::into)
    }
}

impl From<RunJsError> for ToolExecutionError {
    fn from(e: RunJsError) -> Self {
        ToolExecutionError::new(ToolErrorKind::Other, e.to_string())
    }
}

impl RunJs {
    /// Run `code` synchronously on the current thread.
    pub fn run(&self, code: &str) -> Result<RunJsOutput, RunJsError> {
        let runtime = Runtime::new().map_err(|e| RunJsError(e.to_string()))?;
        runtime.set_memory_limit(self.memory_limit);
        runtime.set_max_stack_size(1024 * 1024);
        let deadline = Instant::now() + self.timeout;
        runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
        let context = Context::full(&runtime).map_err(|e| RunJsError(e.to_string()))?;

        let console = Rc::new(RefCell::new(String::new()));
        let outcome = context.with(|ctx| {
            install_console(&ctx, console.clone()).map_err(|e| RunJsError(e.to_string()))?;
            Ok::<_, RunJsError>(evaluate(&ctx, code))
        })?;

        let (result, mut error) = outcome;
        if error.is_some() && Instant::now() > deadline {
            error = Some(format!("timed out after {} s", self.timeout.as_secs_f32()));
        }
        let console = console.borrow().clone();
        Ok(RunJsOutput {
            result: crate::truncate(result, self.max_output),
            console: crate::truncate(console, self.max_output),
            error,
        })
    }
}

fn install_console(ctx: &Ctx<'_>, sink: Rc<RefCell<String>>) -> rquickjs::Result<()> {
    let console = Object::new(ctx.clone())?;
    for level in ["log", "info", "warn", "error", "debug"] {
        let sink = sink.clone();
        let prefix = match level {
            "warn" | "error" => format!("[{level}] "),
            _ => String::new(),
        };
        let f = Function::new(ctx.clone(), move |args: Rest<Coerced<String>>| {
            let line = args
                .0
                .into_iter()
                .map(|c| c.0)
                .collect::<Vec<_>>()
                .join(" ");
            let mut out = sink.borrow_mut();
            out.push_str(&prefix);
            out.push_str(&line);
            out.push('\n');
        })?;
        console.set(level, f)?;
    }
    ctx.globals().set("console", console)
}

/// The result as JSON text, and the error message if the script failed.
fn evaluate(ctx: &Ctx<'_>, code: &str) -> (String, Option<String>) {
    let value = ctx
        .eval::<Value, _>(code)
        .and_then(|v| match v.as_promise() {
            Some(p) => p.finish::<Value>(),
            None => Ok(v),
        });
    match value {
        Ok(v) => match ctx.json_stringify(v) {
            Ok(Some(s)) => (s.to_string().unwrap_or_default(), None),
            Ok(None) => ("undefined".to_owned(), None),
            Err(e) => ("undefined".to_owned(), Some(exception_message(ctx, e))),
        },
        Err(e) => ("undefined".to_owned(), Some(exception_message(ctx, e))),
    }
}

fn exception_message(ctx: &Ctx<'_>, err: rquickjs::Error) -> String {
    if !matches!(err, rquickjs::Error::Exception) {
        return err.to_string();
    }
    let thrown = ctx.catch();
    if let Some(obj) = thrown.as_object() {
        let message: Option<String> = obj.get("message").ok();
        let name: Option<String> = obj.get("name").ok();
        if let Some(message) = message {
            return match name {
                Some(name) => format!("{name}: {message}"),
                None => message,
            };
        }
    }
    thrown
        .get::<Coerced<String>>()
        .map(|c| c.0)
        .unwrap_or_else(|_| "uncaught exception".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_value_and_console() {
        let out = RunJs::new()
            .run("console.log('hi', 1 + 1); ({ a: [1, 2] })")
            .unwrap();
        assert_eq!(out.result, r#"{"a":[1,2]}"#);
        assert_eq!(out.console, "hi 2\n");
        assert_eq!(out.error, None);
    }

    #[test]
    fn reports_thrown_errors() {
        let out = RunJs::new().run("null.x").unwrap();
        assert!(
            out.error.unwrap().starts_with("TypeError"),
            "got a TypeError"
        );
    }

    #[test]
    fn awaits_promises() {
        let out = RunJs::new().run("(async () => 40 + 2)()").unwrap();
        assert_eq!(out.result, "42");
    }

    #[test]
    fn stops_infinite_loops() {
        let out = RunJs::new()
            .timeout(Duration::from_millis(200))
            .run("while (true) {}")
            .unwrap();
        assert!(out.error.unwrap().contains("timed out"));
    }

    #[test]
    fn enforces_memory_limit() {
        let out = RunJs::new()
            .memory_limit(8 * 1024 * 1024)
            .run("let a = []; while (true) a.push('x'.repeat(1e5));")
            .unwrap();
        assert!(out.error.is_some());
    }

    #[test]
    fn has_no_host_access() {
        let out = RunJs::new()
            .run("[typeof require, typeof fetch, typeof std, typeof os]")
            .unwrap();
        assert_eq!(
            out.result,
            r#"["undefined","undefined","undefined","undefined"]"#
        );
    }
}
