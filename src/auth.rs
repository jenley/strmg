use sha2::{Sha256, Digest};
use rand::Rng;

/// Hash a password with SHA-256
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

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_password_deterministic() {
        let h1 = hash_password("test123");
        let h2 = hash_password("test123");
        assert_eq!(h1, h2);
    }

    #[test]
    fn hash_password_different_inputs() {
        let h1 = hash_password("password1");
        let h2 = hash_password("password2");
        assert_ne!(h1, h2);
    }

    #[test]
    fn hash_password_hex_format() {
        let h = hash_password("test");
        assert_eq!(h.len(), 64); // SHA-256 = 32 bytes = 64 hex chars
        assert!(h.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn verify_password_correct() {
        assert!(verify_password("admin", &hash_password("admin")));
    }

    #[test]
    fn verify_password_wrong() {
        assert!(!verify_password("wrong", &hash_password("admin")));
    }

    #[test]
    fn generate_token_length() {
        let token = generate_token();
        assert_eq!(token.len(), 48); // 24 bytes = 48 hex chars
    }

    #[test]
    fn generate_token_uniqueness() {
        let t1 = generate_token();
        let t2 = generate_token();
        assert_ne!(t1, t2);
    }

    #[test]
    fn hash_token_deterministic() {
        let token = "test-token-123";
        assert_eq!(hash_token(token), hash_token(token));
    }

    #[test]
    fn verify_token_correct() {
        let token = generate_token();
        let stored = hash_token(&token);
        assert!(verify_token(&token, &stored));
    }

    #[test]
    fn verify_token_wrong() {
        let token = generate_token();
        let stored = hash_token(&token);
        assert!(!verify_token("wrong-token", &stored));
    }

    #[test]
    fn verify_token_timing_safe() {
        // Different length strings should return false
        assert!(!verify_token("short", &hash_token("a-much-longer-token-string")));
    }
}
