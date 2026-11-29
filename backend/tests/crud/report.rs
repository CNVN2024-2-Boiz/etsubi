use serde_json::{Value, json};
use uuid::Uuid;

use crate::common::{TestServer, TestUser, register_and_login};

fn create_post(user: &TestUser, server: &TestServer, title: &str) -> String {
    let r = user
        .client
        .post(server.url("/api/v1/posts"))
        .bearer_auth(&user.token)
        .json(&json!({"title": title, "content": "<p>Nội dung&nbsp;<b>bài</b></p>"}))
        .send()
        .unwrap();
    assert_eq!(r.status(), 201, "create post: {:?}", r.text());
    r.json::<Value>().unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string()
}

fn create_comment(user: &TestUser, server: &TestServer, post_id: &str, content: &str) -> String {
    let r = user
        .client
        .post(server.url(&format!("/api/v1/posts/{post_id}/comments")))
        .bearer_auth(&user.token)
        .json(&json!({"content": content}))
        .send()
        .unwrap();
    assert_eq!(r.status(), 201, "create comment: {:?}", r.text());
    r.json::<Value>().unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string()
}

fn report(user: &TestUser, server: &TestServer, body: Value) -> (u16, Option<String>) {
    let r = user
        .client
        .post(server.url("/api/v1/reports"))
        .bearer_auth(&user.token)
        .json(&body)
        .send()
        .unwrap();
    let status = r.status().as_u16();
    let code = r
        .json::<Value>()
        .ok()
        .and_then(|v| v["code"].as_str().map(str::to_string));
    (status, code)
}

fn set_muted_in_db(email: &str) {
    use backend::infrastructure::database::schema::users;
    use diesel::prelude::*;

    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL");
    let pool = backend::bootstrap::pool::init(&url);
    let mut conn = pool.get().unwrap();
    diesel::update(users::table.filter(users::email.eq(email)))
        .set(users::muted_until.eq(chrono::Utc::now() + chrono::Duration::days(1)))
        .execute(&mut conn)
        .expect("set muted_until failed");
}

#[test]
fn report_requires_sign_in() {
    let server = TestServer::start();
    let r = reqwest::blocking::Client::new()
        .post(server.url("/api/v1/reports"))
        .json(&json!({"target_type": "user", "target_id": Uuid::new_v4(), "reasons": ["spam"]}))
        .send()
        .unwrap();
    assert_eq!(r.status(), 401);
}

#[test]
fn report_rejects_invalid_input() {
    let server = TestServer::start();
    let author = register_and_login(&server.base);
    let reporter = register_and_login(&server.base);
    let post_id = create_post(&author, &server, "Bài để kiểm tra lỗi");

    let cases = [
        (
            json!({"target_type": "tag", "target_id": post_id, "reasons": ["spam"]}),
            400,
            "invalid_target",
        ),
        (
            json!({"target_type": "post", "target_id": post_id, "reasons": []}),
            400,
            "invalid_reason",
        ),
        // off_topic chỉ dành cho bình luận.
        (
            json!({"target_type": "post", "target_id": post_id, "reasons": ["off_topic"]}),
            400,
            "invalid_reason",
        ),
        (
            json!({"target_type": "post", "target_id": post_id, "reasons": ["other"], "details": "   "}),
            400,
            "details_required",
        ),
        (
            json!({"target_type": "post", "target_id": post_id, "reasons": ["spam"], "details": "ấ".repeat(1001)}),
            400,
            "details_too_long",
        ),
        (
            json!({"target_type": "post", "target_id": Uuid::new_v4(), "reasons": ["spam"]}),
            404,
            "target_not_found",
        ),
        (
            json!({"target_type": "comment", "target_id": Uuid::new_v4(), "reasons": ["spam"]}),
            404,
            "target_not_found",
        ),
        (
            json!({"target_type": "user", "target_id": Uuid::new_v4(), "reasons": ["spam"]}),
            404,
            "target_not_found",
        ),
    ];
    for (body, status, code) in cases {
        assert_eq!(
            report(&reporter, &server, body.clone()),
            (status, Some(code.to_string())),
            "{body}"
        );
    }
    assert_eq!(
        report(
            &reporter,
            &server,
            json!({"target_type": "post", "target_id": post_id, "reasons": ["spam"], "details": "ấ".repeat(1000)})
        ),
        (204, None)
    );
}

#[test]
fn report_blocks_own_content() {
    let server = TestServer::start();
    let author = register_and_login(&server.base);
    let post_id = create_post(&author, &server, "Bài của chính mình");
    let comment_id = create_comment(&author, &server, &post_id, "Bình luận của chính mình");

    for (kind, id) in [
        ("post", post_id),
        ("comment", comment_id),
        ("user", author.id.to_string()),
    ] {
        assert_eq!(
            report(
                &author,
                &server,
                json!({"target_type": kind, "target_id": id, "reasons": ["spam"]})
            ),
            (400, Some("cannot_report_self".into())),
            "{kind}"
        );
    }
}

#[test]
fn report_cooldown_and_hourly_limit() {
    let server = TestServer::start();
    let reporter = register_and_login(&server.base);
    let targets: Vec<TestUser> = (0..11).map(|_| register_and_login(&server.base)).collect();
    let body =
        |t: &TestUser| json!({"target_type": "user", "target_id": t.id, "reasons": ["spam"]});

    assert_eq!(report(&reporter, &server, body(&targets[0])), (204, None));
    assert_eq!(
        report(&reporter, &server, body(&targets[0])),
        (409, Some("report_cooldown".into()))
    );

    for t in &targets[1..10] {
        assert_eq!(report(&reporter, &server, body(t)), (204, None));
    }
    assert_eq!(
        report(&reporter, &server, body(&targets[10])),
        (409, Some("report_limit".into()))
    );
}

#[test]
fn muted_user_can_still_report() {
    let server = TestServer::start();
    let author = register_and_login(&server.base);
    let muted = register_and_login(&server.base);
    let post_id = create_post(&author, &server, "Bài cho người bị tắt tiếng");
    set_muted_in_db(&muted.email);

    assert_eq!(
        report(
            &muted,
            &server,
            json!({"target_type": "post", "target_id": post_id, "reasons": ["spam"]})
        ),
        (204, None)
    );
    let r = muted
        .client
        .post(server.url(&format!("/api/v1/posts/{post_id}/comments")))
        .bearer_auth(&muted.token)
        .json(&json!({"content": "x"}))
        .send()
        .unwrap();
    assert_eq!(r.status(), 403);
}
