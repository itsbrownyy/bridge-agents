//! Run the real CLI with a scripted provider and an isolated home.
use serde_json::json;
use std::io::Write;
use std::process::{Command, Stdio};

fn chat(code: &str, policy: &str, input: &[u8]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("runtime");
    let ws = dir.path().join("workspace");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&ws).unwrap();
    let script = home.join("script.json");
    std::fs::write(&script, json!([{"code":code}]).to_string()).unwrap();
    std::fs::write(home.join("policy.toml"), policy).unwrap();
    std::fs::write(
        home.join("runtime.toml"),
        format!(
            "[[providers]]\nid='mock'\nkind='mock'\nbase_url='{}'\n[[agents]]\nid='a'\nname='Test'\nmodel='mock/scripted'\nworkspace='{}'\n",
            script.display(), ws.display()
        ),
    )
    .unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_bridge"))
        .env("HOME", &ws)
        .arg("--home")
        .arg(&home)
        .args(["chat", "go"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    assert!(child.wait().unwrap().success());
    dir
}

#[test]
fn chat_requires_explicit_approval() {
    let writes = |answer: &str| {
        chat(
            "fs.write('marker', 'approved')",
            "[defaults]\nwrite='ask'",
            answer.as_bytes(),
        )
        .path()
        .join("workspace/marker")
        .exists()
    };
    assert!(writes("once\n"));
    assert_eq!(["no\n", "", "\n", "oops\n"].map(writes), [false; 4]);
}
