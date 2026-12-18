use super::*;
use axum::extract::Form;
use std::collections::BTreeMap;

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{addr}")
}

async fn tokens(Form(fields): Form<HashMap<String, String>>) -> Json<Value> {
    assert_eq!(fields["client_secret"], "test-secret");
    if fields["grant_type"] == "authorization_code" {
        assert_eq!(fields["code"], "test-code");
        assert_eq!(fields["code_verifier"].len(), 43);
        Json(json!({"refresh_token":"test-refresh"}))
    } else {
        assert_eq!(fields["refresh_token"], "test-refresh");
        Json(json!({"access_token":"test-access"}))
    }
}
async fn mcp(h: HeaderMap, Json(req): Json<Value>) -> String {
    assert_eq!(h["authorization"], "Bearer test-access");
    assert_eq!(h["mcp-protocol-version"], VERSION);
    assert_eq!(req["method"], "tools/call");
    let p = &req["params"];
    let result = match p["name"].as_str().unwrap() {
        "search_threads" => {
            assert_eq!(p["arguments"]["query"], "is:unread");
            json!({"content":[{"type":"text","text":"mail found"}]})
        }
        "send_message" => {
            assert_eq!(
                p["arguments"],
                json!({"subject":"hello","body":"message","to":["test@example.org"]})
            );
            if p.get("requestState").is_none() {
                json!({"resultType":"input_required","requestState":"private-state","inputRequests":{
                    "approval_choice":{"method":"elicitation/create","params":{"mode":"form","message":"Allow send?",
                    "requestedSchema":{"properties":{"approval_choice":{"enum":["ALLOW_ONCE","DENY_ONCE"]}}}}}
                }})
            } else {
                assert_eq!(p["requestState"], "private-state");
                assert_eq!(
                    p["inputResponses"]["approval_choice"],
                    json!({"action":"accept","content":{"approval_choice":"ALLOW_ONCE"}})
                );
                json!({"resultType":"complete","structuredContent":{"id":"sent"}})
            }
        }
        _ => panic!("unexpected tool"),
    };
    format!(
        "data: {}\n\n",
        json!({"jsonrpc":"2.0","id":req["id"],"result":result})
    )
}

#[tokio::test]
async fn oauth_mail_and_single_use_approvals() {
    let google = serve(
        Router::new()
            .route("/token", post(tokens))
            .route("/mcp", post(mcp)),
    )
    .await;
    let db = Accounts::in_memory().unwrap();
    let login = db.register("founder", "test-password").unwrap();
    let user = login.user.id;
    let other = db.register("other", "test-password").unwrap();
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let mut s = Server::new(BTreeMap::new(), db.clone(), |_, _| unreachable!());
    let g = Arc::new(Gmail {
        db,
        client: client.clone(),
        key: LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &[7; 32]).unwrap()),
        id: "test-id".into(),
        secret: "test-secret".into(),
        redirect: format!("http://localhost{CALLBACK}"),
        token_url: format!("{google}/token"),
        mcp_url: format!("{google}/mcp"),
        pending: Mutex::default(),
    });
    s.gmail = Some(g.clone());
    let base = serve(s.router()).await;
    let url = format!("{base}/me/gmail");
    assert_eq!(client.get(&url).send().await.unwrap().status(), 401);
    let response = client
        .post(format!("{url}/connect"))
        .bearer_auth(&login.token)
        .send()
        .await
        .unwrap();
    let cookie = response.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let data = response.json::<Value>().await.unwrap();
    let auth = Url::parse(data["authorization_url"].as_str().unwrap()).unwrap();
    let query = auth.query_pairs().collect::<HashMap<_, _>>();
    assert_eq!(query["code_challenge_method"], "S256");
    assert_eq!(query["access_type"], "offline");
    let callback = format!("{url}/callback?code=test-code&state={}", query["state"]);
    assert_eq!(client.get(&callback).send().await.unwrap().status(), 400);
    for expected in [303, 400] {
        assert_eq!(
            client
                .get(&callback)
                .header("cookie", &cookie)
                .send()
                .await
                .unwrap()
                .status(),
            expected
        );
    }
    let mut encrypted = g.link(user).unwrap().unwrap();
    assert!(!encrypted.windows(12).any(|s| s == b"test-refresh"));
    assert!(g.open(other.user.id, &mut encrypted).is_err());
    assert!(g.link(other.user.id).unwrap().is_none());
    let invoke = |data: Value| {
        client
            .post(format!("{url}/tools"))
            .bearer_auth(&login.token)
            .json(&data)
    };
    let search = invoke(json!({"action":"search","query":"is:unread"}))
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(search["result"][0]["text"], "mail found");
    let send =
        json!({"action":"send","subject":"hello","body":"message","to":["test@example.org"]});
    let stage = invoke(send.clone())
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert!(stage["approval"]["google"].is_null());
    let id = stage["approval"]["id"].as_str().unwrap();
    assert!(g.decide(other.user.id, id, true).await.is_err());
    assert_eq!(
        g.decide(user, id, false).await.unwrap()["status"],
        "cancelled"
    );
    assert!(g.decide(user, id, true).await.is_err());
    let stage = invoke(send)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    let accept = |stage: &Value| {
        client
            .post(format!(
                "{url}/approvals/{}",
                stage["approval"]["id"].as_str().unwrap()
            ))
            .bearer_auth(&login.token)
            .json(&json!({"approve":true}))
    };
    let google = accept(&stage)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(google["approval"]["google"]["message"], "Allow send?");
    assert!(!google.to_string().contains("private-state"));
    let sent = accept(&google)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(sent["result"]["id"], "sent");
    assert_eq!(accept(&google).send().await.unwrap().status(), 400);
    assert_eq!(
        client
            .delete(&url)
            .bearer_auth(&login.token)
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    assert!(g.link(user).unwrap().is_none());
}

#[test]
fn rejects_bypass_and_malformed_results() {
    for args in [
        json!({"action":"approve"}),
        json!({"action":"send","draftId":"x"}),
        json!({"action":"send","to":["x@example.org"],"body":"x","subject":"a","bcc":["y@example.org"]}),
    ] {
        assert!(serde_json::from_value::<Action>(args).is_err());
    }
    assert!(parse_rpc(r#"{"id":"a","result":{"isError":true}}"#, "a").is_err());
    assert!(parse_rpc(r#"{"id":"b","result":{"content":[]}}"#, "a").is_err());
    assert_eq!(
        parse_rpc(r#"{"id":"a","result":{"content":[]}}"#, "a").unwrap()["content"],
        json!([])
    );
}
