//! User accounts in SQLite: a username and password each, login sessions,
//! and the facts about each user's company ([`CompanyProfile`]).
//!
//! Passwords are stored as Argon2id hashes. A login gives a random token;
//! only its SHA-256 hash is stored, so a copy of the database does not let
//! anyone log in.
//!
//! The methods block: hashing a password takes tens of milliseconds, so call
//! [`Accounts::register`] and [`Accounts::login`] off the async runtime. The
//! other methods are single-row lookups.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use argon2::Argon2;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::company::{CompanyProfile, InvalidProfile};

/// A user's id.
pub type UserId = i64;

/// Shortest password accepted.
pub const MIN_PASSWORD: usize = 8;

/// Longest password accepted, in bytes.
pub const MAX_PASSWORD: usize = 256;

/// How long a login lasts by default.
pub const SESSION_TTL: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// A user account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct User {
    /// The user's id.
    pub id: UserId,
    /// The name the user registered with.
    pub username: String,
    /// When the account was made, in seconds since the Unix epoch.
    pub created_at: i64,
}

/// A successful registration or login.
#[derive(Debug, Clone, Serialize)]
pub struct Login {
    /// Who logged in.
    pub user: User,
    /// The session token: send it as `Authorization: Bearer <token>` or in
    /// the `bonko_session` cookie.
    pub token: String,
    /// When the token stops working, in seconds since the Unix epoch.
    pub expires_at: i64,
}

/// Why an account operation failed.
#[derive(Debug, thiserror::Error)]
pub enum AccountError {
    /// The username is not allowed.
    #[error("a username has 3 to 32 characters: letters, digits, `.`, `_` and `-`")]
    BadUsername,
    /// The password is too short or too long.
    #[error("a password has {MIN_PASSWORD} to {MAX_PASSWORD} characters")]
    BadPassword,
    /// Another account has this username.
    #[error("this username is taken")]
    Taken,
    /// The username or the password is wrong.
    #[error("wrong username or password")]
    WrongCredentials,
    /// A company profile was refused.
    #[error(transparent)]
    InvalidProfile(#[from] InvalidProfile),
    /// The database failed.
    #[error("storage: {0}")]
    Storage(#[from] rusqlite::Error),
    /// Hashing failed.
    #[error("password hashing: {0}")]
    Hash(String),
}

/// The account database. Cheap to clone.
#[derive(Clone)]
pub struct Accounts {
    conn: Arc<Mutex<Connection>>,
    session_ttl: Duration,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT    NOT NULL,
    created_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS gmail_links (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    credential BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS gmail_oauth (
    state TEXT PRIMARY KEY,
    session TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    browser TEXT NOT NULL,
    verifier TEXT NOT NULL,
    expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS companies (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    profile    TEXT    NOT NULL,
    updated_at INTEGER NOT NULL
);
";

impl Accounts {
    /// Opens (or creates) the database at `path`.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, AccountError> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::with(conn)
    }

    /// A database in memory, for tests.
    pub fn in_memory() -> Result<Self, AccountError> {
        Self::with(Connection::open_in_memory()?)
    }

    fn with(conn: Connection) -> Result<Self, AccountError> {
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            session_ttl: SESSION_TTL,
        })
    }

    /// How long a login lasts. Default [`SESSION_TTL`].
    pub fn session_ttl(mut self, ttl: Duration) -> Self {
        self.session_ttl = ttl;
        self
    }

    pub(crate) fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Makes an account and logs it in.
    pub fn register(&self, username: &str, password: &str) -> Result<Login, AccountError> {
        let username = username.trim();
        if !valid_username(username) {
            return Err(AccountError::BadUsername);
        }
        if password.chars().count() < MIN_PASSWORD || password.len() > MAX_PASSWORD {
            return Err(AccountError::BadPassword);
        }
        let hash = hash_password(password)?;
        let now = now();
        let inserted = self.conn().execute(
            "INSERT INTO users (username, password_hash, created_at) VALUES (?1, ?2, ?3)",
            params![username, hash, now],
        );
        match inserted {
            Ok(_) => {}
            Err(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                return Err(AccountError::Taken);
            }
            Err(e) => return Err(e.into()),
        }
        let id = self.conn().last_insert_rowid();
        let user = User {
            id,
            username: username.to_owned(),
            created_at: now,
        };
        self.new_session(user)
    }

    /// Checks the password and starts a session.
    pub fn login(&self, username: &str, password: &str) -> Result<Login, AccountError> {
        let found: Option<(User, String)> = self
            .conn()
            .query_row(
                "SELECT id, username, created_at, password_hash FROM users WHERE username = ?1",
                params![username.trim()],
                |r| {
                    Ok((
                        User {
                            id: r.get(0)?,
                            username: r.get(1)?,
                            created_at: r.get(2)?,
                        },
                        r.get(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((user, hash)) = found else {
            // Take as long as for a real account, so timing does not tell
            // which usernames exist.
            let _ = verify_password(password, dummy_hash());
            return Err(AccountError::WrongCredentials);
        };
        if password.len() > MAX_PASSWORD || !verify_password(password, &hash) {
            return Err(AccountError::WrongCredentials);
        }
        self.new_session(user)
    }

    fn new_session(&self, user: User) -> Result<Login, AccountError> {
        let token = random_token()?;
        let now = now();
        let expires_at = now + self.session_ttl.as_secs() as i64;
        let conn = self.conn();
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?1", params![now])?;
        conn.execute(
            "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?1, ?2, ?3)",
            params![token_hash(&token), user.id, expires_at],
        )?;
        Ok(Login {
            user,
            token,
            expires_at,
        })
    }

    /// The user a session token belongs to, if it is current.
    pub fn user_for_token(&self, token: &str) -> Result<Option<User>, AccountError> {
        Ok(self
            .conn()
            .query_row(
                "SELECT u.id, u.username, u.created_at FROM sessions s \
                 JOIN users u ON u.id = s.user_id \
                 WHERE s.token_hash = ?1 AND s.expires_at > ?2",
                params![token_hash(token), now()],
                |r| {
                    Ok(User {
                        id: r.get(0)?,
                        username: r.get(1)?,
                        created_at: r.get(2)?,
                    })
                },
            )
            .optional()?)
    }

    /// Ends the session of `token`.
    pub fn logout(&self, token: &str) -> Result<(), AccountError> {
        self.conn().execute(
            "DELETE FROM sessions WHERE token_hash = ?1",
            params![token_hash(token)],
        )?;
        Ok(())
    }

    /// The facts about `user`'s company; empty if none are saved.
    pub fn company(&self, user: UserId) -> Result<CompanyProfile, AccountError> {
        let json: Option<String> = self
            .conn()
            .query_row(
                "SELECT profile FROM companies WHERE user_id = ?1",
                params![user],
                |r| r.get(0),
            )
            .optional()?;
        Ok(json
            .and_then(|j| serde_json::from_str(&j).ok())
            .unwrap_or_default())
    }

    /// Replaces the facts about `user`'s company.
    pub fn set_company(
        &self,
        user: UserId,
        profile: CompanyProfile,
    ) -> Result<CompanyProfile, AccountError> {
        let profile = profile.normalized()?;
        let json = serde_json::to_string(&profile).map_err(|e| InvalidProfile(e.to_string()))?;
        self.conn().execute(
            "INSERT INTO companies (user_id, profile, updated_at) VALUES (?1, ?2, ?3) \
             ON CONFLICT(user_id) DO UPDATE SET profile = ?2, updated_at = ?3",
            params![user, json, now()],
        )?;
        Ok(profile)
    }

    /// Changes the fields in `patch` (see [`CompanyProfile::patched`]).
    pub fn update_company(
        &self,
        user: UserId,
        patch: &Map<String, Value>,
    ) -> Result<CompanyProfile, AccountError> {
        Ok(self.update_company_and_note(user, patch, None)?.0)
    }

    /// Changes the fields in `patch` and adds `note` to the notes (see
    /// [`CompanyProfile::with_note`]). Also says whether anything changed.
    pub fn update_company_and_note(
        &self,
        user: UserId,
        patch: &Map<String, Value>,
        note: Option<&str>,
    ) -> Result<(CompanyProfile, bool), AccountError> {
        // One lock for read and write, so concurrent patches do not lose
        // each other's fields.
        let conn = self.conn();
        let current: CompanyProfile = conn
            .query_row(
                "SELECT profile FROM companies WHERE user_id = ?1",
                params![user],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|j| serde_json::from_str(&j).ok())
            .unwrap_or_default();
        let mut next = current.patched(patch)?;
        if let Some(note) = note {
            next = next.with_note(note)?;
        }
        if next == current {
            return Ok((next, false));
        }
        let json = serde_json::to_string(&next).map_err(|e| InvalidProfile(e.to_string()))?;
        conn.execute(
            "INSERT INTO companies (user_id, profile, updated_at) VALUES (?1, ?2, ?3) \
             ON CONFLICT(user_id) DO UPDATE SET profile = ?2, updated_at = ?3",
            params![user, json, now()],
        )?;
        Ok((next, true))
    }
}

fn valid_username(name: &str) -> bool {
    (3..=32).contains(&name.len())
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}

fn hash_password(password: &str) -> Result<String, AccountError> {
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|e| AccountError::Hash(e.to_string()))?;
    let salt = SaltString::encode_b64(&salt).map_err(|e| AccountError::Hash(e.to_string()))?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| AccountError::Hash(e.to_string()))
}

fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash).is_ok_and(|parsed| {
        Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok()
    })
}

/// A hash of no one's password, to verify against for unknown usernames.
fn dummy_hash() -> &'static str {
    static HASH: OnceLock<String> = OnceLock::new();
    HASH.get_or_init(|| hash_password("no account has this password").unwrap_or_default())
}

fn random_token() -> Result<String, AccountError> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| AccountError::Hash(e.to_string()))?;
    Ok(hex(&bytes))
}

pub(crate) fn token_hash(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn register_login_logout() {
        let accounts = Accounts::in_memory().unwrap();
        let reg = accounts.register("Ada", "correct horse").unwrap();
        assert_eq!(reg.user.username, "Ada");
        assert_eq!(reg.token.len(), 64);
        assert_eq!(
            accounts.user_for_token(&reg.token).unwrap(),
            Some(reg.user.clone())
        );

        // Usernames are unique whatever their case, and log in in any case.
        assert!(matches!(
            accounts.register("ada", "another password"),
            Err(AccountError::Taken)
        ));
        let login = accounts.login("ADA", "correct horse").unwrap();
        assert_eq!(login.user.id, reg.user.id);
        assert_ne!(login.token, reg.token);

        for (name, pw) in [("Ada", "wrong horse"), ("Bob", "correct horse")] {
            assert!(matches!(
                accounts.login(name, pw),
                Err(AccountError::WrongCredentials)
            ));
        }

        accounts.logout(&reg.token).unwrap();
        assert_eq!(accounts.user_for_token(&reg.token).unwrap(), None);
        assert!(accounts.user_for_token(&login.token).unwrap().is_some());
        assert_eq!(accounts.user_for_token("nonsense").unwrap(), None);
    }

    #[test]
    fn refuses_bad_names_and_passwords() {
        let accounts = Accounts::in_memory().unwrap();
        for name in ["ab", "a b c", "ümlaut", &"x".repeat(33)] {
            assert!(
                matches!(
                    accounts.register(name, "long enough"),
                    Err(AccountError::BadUsername)
                ),
                "{name}"
            );
        }
        assert!(matches!(
            accounts.register("carol", "short"),
            Err(AccountError::BadPassword)
        ));
    }

    #[test]
    fn expired_sessions_do_not_count() {
        let accounts = Accounts::in_memory().unwrap().session_ttl(Duration::ZERO);
        let reg = accounts.register("dora", "long enough").unwrap();
        assert_eq!(accounts.user_for_token(&reg.token).unwrap(), None);
    }

    #[test]
    fn company_profiles_are_per_user() {
        let accounts = Accounts::in_memory().unwrap();
        let a = accounts.register("anna", "long enough").unwrap().user.id;
        let b = accounts.register("berta", "long enough").unwrap().user.id;
        assert!(accounts.company(a).unwrap().is_empty());

        let p = accounts
            .update_company(a, json!({ "name": "Alpha" }).as_object().unwrap())
            .unwrap();
        assert_eq!(p.name.as_deref(), Some("Alpha"));
        accounts
            .update_company(a, json!({ "state": "Tirol" }).as_object().unwrap())
            .unwrap();
        let p = accounts.company(a).unwrap();
        assert_eq!(p.name.as_deref(), Some("Alpha"));
        assert_eq!(p.state.as_deref(), Some("Tirol"));
        assert!(accounts.company(b).unwrap().is_empty());

        // Replacing drops what is left out.
        let p = accounts
            .set_company(
                a,
                CompanyProfile {
                    owner: Some("Anna".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(p.name, None);
        assert_eq!(accounts.company(a).unwrap(), p);
    }

    #[test]
    fn data_survives_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bonko.db");
        let token = {
            let accounts = Accounts::open(&path).unwrap();
            let reg = accounts.register("emil", "long enough").unwrap();
            accounts
                .update_company(reg.user.id, json!({ "employees": 3 }).as_object().unwrap())
                .unwrap();
            reg.token
        };
        let accounts = Accounts::open(&path).unwrap();
        let user = accounts.user_for_token(&token).unwrap().unwrap();
        assert_eq!(accounts.company(user.id).unwrap().employees, Some(3));
    }
}
