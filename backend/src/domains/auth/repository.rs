use anyhow::Result;
use uuid::Uuid;

use crate::infrastructure::database::models::entities::{ConsentRecord, NewConsent, User};

pub trait AuthRepository: Send + Sync {
    fn create(&self, user: &User, consents: &[NewConsent]) -> Result<User>;

    fn update_password(&self, id: Uuid, hashed_password: &str) -> Result<User>;

    fn increment_token_version(&self, id: Uuid) -> Result<i32>;

    fn delete(&self, id: Uuid) -> Result<()>;

    fn activate(&self, id: Uuid) -> Result<bool>;

    fn list_consents(&self, user_id: Uuid) -> Result<Vec<ConsentRecord>>;
}
