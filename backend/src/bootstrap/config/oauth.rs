use std::env;

#[derive(Debug, Clone)]
pub struct OAuthConfig {
    pub client_id: String,
    pub client_secret: String,
    pub redirect_url: String,
    pub issue_url: String,
}

impl OAuthConfig {
    pub fn from_env() -> Self {
        Self {
            // Google la tuy chon, dang nhap mat khau van chay khi chua co OAuth client.
            client_id: env::var("OAUTH_CLIENT_ID").unwrap_or_default(),
            client_secret: env::var("OAUTH_CLIENT_SECRET").unwrap_or_default(),
            redirect_url: env::var("OAUTH_REDIRECT_URI").unwrap_or_default(),
            issue_url: env::var("OAUTH_ISSUER_URL")
                .unwrap_or_else(|_| "https://accounts.google.com".into()),
        }
    }
}
