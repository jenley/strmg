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
