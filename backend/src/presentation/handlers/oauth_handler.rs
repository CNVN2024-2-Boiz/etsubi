use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

use actix_web::{Error, HttpRequest, HttpResponse, error, get, http::header, post, web};
use openidconnect::{
    AuthorizationCode, ClientId, ClientSecret, CsrfToken, IssuerUrl, Nonce,
    PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope, TokenResponse,
    core::{CoreAuthenticationFlow, CoreClient, CoreProviderMetadata},
};
use serde::Deserialize;
use serde_json::json;

use super::auth_handler::request_origin;
use crate::{
    bootstrap::state::AppState,
    domains::auth::consent::ConsentInput,
    presentation::dto::auth_dto::LoginResponse,
};

const GOOGLE_ISSUER: &str = "https://accounts.google.com";
const FLOW_TTL: Duration = Duration::from_secs(300);
const MAX_FLOWS: usize = 512;

// Luồng ngắn hạn chỉ ở bộ nhớ; không lưu token Google hay tạo bảng mới.
#[derive(Default)]
pub struct GoogleFlows(Mutex<HashMap<String, Flow>>);

struct Flow {
    expires: Instant,
    browser_challenge: String,
    consent: Option<ConsentInput>,
    stage: Stage,
}

enum Stage {
    Pending(Box<Pending>),
    Verified(Identity),
}

struct Pending {
    metadata: CoreProviderMetadata,
    nonce: Nonce,
    pkce: PkceCodeVerifier,
}

struct Identity {
    subject: String,
    email: String,
    name: String,
}

#[derive(Deserialize)]
struct Start {
    challenge: String,
    #[serde(default)]
    accept_terms: bool,
    #[serde(default)]
    accept_privacy: bool,
}

#[derive(Deserialize)]
struct Callback {
    state: String,
    code: Option<String>,
}

#[derive(Deserialize)]
struct Exchange {
    state: String,
    verifier: String,
}

fn proof(value: &str) -> bool {
    value.len() == 43
        && value.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn google_http() -> Result<reqwest::Client, Error> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| error::ErrorInternalServerError("Cannot initialize Google client"))
}

fn google_target(state: &AppState, fragment: &str) -> Result<HttpResponse, Error> {
    // Chỉ trả về đích đặt trong cấu hình máy chủ, không nhận URL từ trình duyệt.
    let target = format!("{}/login/#{fragment}", state.config.mail.app_base_url);
    Ok(HttpResponse::SeeOther()
        .insert_header((header::LOCATION, target))
        .insert_header((header::CACHE_CONTROL, "no-store"))
        .insert_header((header::REFERRER_POLICY, "no-referrer"))
        .finish())
}

#[post("/auth/oauth/google")]
pub async fn start(
    app: web::Data<AppState>,
    req: HttpRequest,
    body: web::Json<Start>,
) -> Result<HttpResponse, Error> {
    let config = &app.config.oauth;
    if config.client_id.trim().is_empty()
        || config.client_secret.trim().is_empty()
        || config.client_id.starts_with("your-client-id.")
        || config.client_id == "local-placeholder.invalid"
        || config.redirect_url.trim().is_empty()
        || config.issue_url != GOOGLE_ISSUER
    {
        return Err(error::ErrorServiceUnavailable("Google sign-in is not configured"));
    }
    if !proof(&body.challenge) {
        return Err(error::ErrorBadRequest("Invalid browser challenge"));
    }
    let http = google_http()?;
    let issuer = IssuerUrl::new(GOOGLE_ISSUER.into()).map_err(error::ErrorInternalServerError)?;
    let metadata = CoreProviderMetadata::discover_async(issuer, &http)
        .await
        .map_err(|_| error::ErrorBadGateway("Cannot discover Google OIDC provider"))?;
    let redirect = RedirectUrl::new(config.redirect_url.clone())
        .map_err(|_| error::ErrorInternalServerError("Invalid Google redirect configuration"))?;
    let client = CoreClient::from_provider_metadata(
        metadata.clone(),
        ClientId::new(config.client_id.clone()),
        Some(ClientSecret::new(config.client_secret.clone())),
    )
    .set_redirect_uri(redirect);
    let (challenge, pkce) = PkceCodeChallenge::new_random_sha256();
    let (url, state, nonce) = client
        .authorize_url(CoreAuthenticationFlow::AuthorizationCode, CsrfToken::new_random, Nonce::new_random)
        .add_scope(Scope::new("email".into()))
        .add_scope(Scope::new("profile".into()))
        .set_pkce_challenge(challenge)
        .url();

    // Chỉ đăng ký mới khi người dùng chủ động xác nhận cả hai văn bản Etsubi.
    let consent = (body.accept_terms && body.accept_privacy).then(|| {
        let (ip_address, user_agent) = request_origin(&req);
        ConsentInput { accept_terms: true, accept_privacy: true, ip_address, user_agent }
    });
    let mut flows = app.google_flows.0.lock().map_err(|_| error::ErrorInternalServerError("Google flow store unavailable"))?;
    flows.retain(|_, flow| flow.expires > Instant::now());
    if flows.len() >= MAX_FLOWS {
        return Err(error::ErrorServiceUnavailable("Too many pending Google requests"));
    }
    flows.insert(state.secret().clone(), Flow {
        expires: Instant::now() + FLOW_TTL,
        browser_challenge: body.challenge.clone(),
        consent,
        stage: Stage::Pending(Box::new(Pending { metadata, nonce, pkce })),
    });
    Ok(HttpResponse::Ok().insert_header((header::CACHE_CONTROL, "no-store"))
        .json(json!({ "authorization_url": url.to_string(), "state": state.secret() })))
}

#[get("/auth/oauth/callback")]
pub async fn callback(
    app: web::Data<AppState>,
    query: web::Query<Callback>,
) -> Result<HttpResponse, Error> {
    // Lấy state một lần trước khi gửi code cho Google. Không giữ Mutex khi chờ mạng.
    let mut flow = {
        let mut flows = app.google_flows.0.lock().map_err(|_| error::ErrorInternalServerError("Google flow store unavailable"))?;
        if !flows.get(&query.state).is_some_and(|flow| matches!(flow.stage, Stage::Pending(_))) {
            return Err(error::ErrorBadRequest("Invalid Google state"));
        }
        flows.remove(&query.state).expect("checked above")
    };
    if flow.expires <= Instant::now() {
        return Err(error::ErrorBadRequest("Expired Google state"));
    }
    let Stage::Pending(pending) = flow.stage else { unreachable!() };
    let Some(code) = query.code.as_ref() else {
        return google_target(&app, "google_error=1");
    };
    let identity = google_identity(&app, *pending, code).await;
    let Ok(identity) = identity else {
        return google_target(&app, "google_error=1");
    };
    flow.stage = Stage::Verified(identity);
    flow.expires = Instant::now() + Duration::from_secs(60);
    let mut flows = app.google_flows.0.lock().map_err(|_| error::ErrorInternalServerError("Google flow store unavailable"))?;
    if flows.len() >= MAX_FLOWS {
        return google_target(&app, "google_error=1");
    }
    flows.insert(query.state.clone(), flow);
    // Chi co state cong khai trong fragment; JWT chi di qua POST exchange.
    google_target(&app, &format!("google_state={}", query.state))
}

async fn google_identity(app: &AppState, pending: Pending, code: &str) -> Result<Identity, Error> {
    let config = &app.config.oauth;
    let redirect = RedirectUrl::new(config.redirect_url.clone())
        .map_err(error::ErrorInternalServerError)?;
    let client = CoreClient::from_provider_metadata(
        pending.metadata,
        ClientId::new(config.client_id.clone()),
        Some(ClientSecret::new(config.client_secret.clone())),
    )
    .set_redirect_uri(redirect);
    let response = client.exchange_code(AuthorizationCode::new(code.into()))
        .map_err(|_| error::ErrorBadGateway("Google token endpoint is unavailable"))?
        .set_pkce_verifier(pending.pkce)
        .request_async(&google_http()?)
        .await
        .map_err(|_| error::ErrorBadGateway("Google code exchange failed"))?;
    let id_token = response.id_token().ok_or_else(|| error::ErrorUnauthorized("Missing Google ID token"))?;
    let claims = id_token.claims(&client.id_token_verifier(), &pending.nonce)
        .map_err(|_| error::ErrorUnauthorized("Invalid Google identity"))?;
    let email = claims.email().filter(|_| claims.email_verified() == Some(true))
        .ok_or_else(|| error::ErrorUnauthorized("Google email is not verified"))?;
    let name = claims.name().and_then(|name| name.get(None)).map(|name| name.as_str().to_owned())
        .unwrap_or_default();
    Ok(Identity { subject: claims.subject().to_string(), email: email.to_string(), name })
}

#[post("/auth/oauth/exchange")]
pub async fn exchange(
    app: web::Data<AppState>,
    body: web::Json<Exchange>,
) -> Result<HttpResponse, Error> {
    if !proof(&body.verifier) {
        return Err(error::ErrorUnauthorized("Invalid Google login proof"));
    }
    let verifier = PkceCodeVerifier::new(body.verifier.clone());
    let challenge = PkceCodeChallenge::from_code_verifier_sha256(&verifier);
    let flow = {
        let mut flows = app.google_flows.0.lock().map_err(|_| error::ErrorInternalServerError("Google flow store unavailable"))?;
        let valid = flows.get(&body.state).is_some_and(|flow| {
            flow.expires > Instant::now()
                && matches!(flow.stage, Stage::Verified(_))
                && flow.browser_challenge == challenge.as_str()
        });
        if !valid {
            return Err(error::ErrorUnauthorized("Invalid or expired Google login"));
        }
        flows.remove(&body.state).expect("checked above")
    };
    let Stage::Verified(identity) = flow.stage else { unreachable!() };
    let service = app.auth_service.clone();
    let (user, token) = web::block(move || {
        service.login_google(&identity.subject, &identity.email, &identity.name, flow.consent)
    })
    .await
    .map_err(error::ErrorInternalServerError)??;
    Ok(HttpResponse::Ok().insert_header((header::CACHE_CONTROL, "no-store"))
        .json(LoginResponse { user_id: user.id, token }))
}
