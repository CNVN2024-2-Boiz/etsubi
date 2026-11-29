use std::sync::Arc;

use crate::{
    bootstrap::{config::AppConfig, pool::DbPool},
    domains::{
        auth::service::AuthService, bookmark::service::BookmarkService,
        comment::service::CommentService, follow::service::FollowService,
        notification::service::NotificationService, post::service::PostService,
        reaction::service::ReactionService, report::service::ReportService,
        tag::service::TagService,
        translation::service::TranslationService, user::service::UserService,
    },
};

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<AppConfig>,
    pub pool: DbPool,
    pub auth_service: Arc<AuthService>,
    pub google_flows: Arc<crate::presentation::handlers::oauth_handler::GoogleFlows>,
    pub user_service: Arc<UserService>,
    pub post_service: Arc<PostService>,
    pub comment_service: Arc<CommentService>,
    pub tag_service: Arc<TagService>,
    pub bookmark_service: Arc<BookmarkService>,
    pub follow_service: Arc<FollowService>,
    pub reaction_service: Arc<ReactionService>,
    pub notification_service: Arc<NotificationService>,
    pub translation_service: Arc<TranslationService>,
    pub report_service: Arc<ReportService>,
}
