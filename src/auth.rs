use sha2::{Sha256, Digest};
use rand::Rng;
use std::time::{SystemTime, UNIX_EPOCH};

/// Hash a password with SHA-256 (simplified for V1, upgradeable to scrypt later)
pub fn hash_password(password: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(password.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Verify a password against a stored hash
pub fn verify_password(password: &str, stored_hash: &str) -> bool {
    hash_password(password) == stored_hash
}

/// Generate a random session token (48 hex chars)
pub fn generate_token() -> String {
    let mut rng = rand::thread_rng();
    let bytes: Vec<u8> = (0..24).map(|_| rng.gen()).collect();
    hex_encode(&bytes)
}

/// SHA-256 hash a token for storage
pub fn hash_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Verify a token against a stored hash using constant-time comparison
pub fn verify_token(token: &str, stored_hash: &str) -> bool {
    let computed = hash_token(token);
    // Constant-time comparison to prevent timing attacks
    if computed.len() != stored_hash.len() {
        return false;
    }
    computed.bytes().zip(stored_hash.bytes()).fold(0, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// Get current timestamp as ISO string
pub fn now_iso() -> String {
    let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let secs = d.as_secs();
    let days = secs / 86400;
    let time_of_day = secs % 86400;
    let h = time_of_day / 3600;
    let m = (time_of_day % 3600) / 60;
    let s = time_of_day % 60;
    let y = 1970 + days / 365;
    let remaining = days % 365;
    let mo = remaining / 30 + 1;
    let d = remaining % 30 + 1;
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", y, mo, d, h, m, s)
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_hash_password_deterministic() {
        let h1 = hash_password("test123");
        let h2 = hash_password("test123");
        assert_eq!(h1, h2);
        assert_eq!(h1.len(), 64); // SHA-256 hex = 64 chars
    }

    #[test]
    fn test_verify_password() {
        let hash = hash_password("mypassword");
        assert!(verify_password("mypassword", &hash));
        assert!(!verify_password("wrongpassword", &hash));
    }

    #[test]
    fn test_generate_token_unique() {
        let t1 = generate_token();
        let t2 = generate_token();
        assert_ne!(t1, t2);
        assert_eq!(t1.len(), 48); // 24 bytes = 48 hex chars
    }

    #[test]
    fn test_token_hash_verify() {
        let token = generate_token();
        let hash = hash_token(&token);
        assert!(verify_token(&token, &hash));
        assert!(!verify_token("wrong", &hash));
    }
}
