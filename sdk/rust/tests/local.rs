use hfzero::{Options, Renderer};
#[test]
fn roundtrip() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    let hf = Renderer::new(
        root.join("src/cli.mjs"),
        std::env::var_os("HFZ_ENGINE")
            .map(std::path::PathBuf::from)
            .unwrap_or(root.join("build/hfz-portable")),
    );
    let dir = std::env::temp_dir().join(format!("hfz-rust-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let html = dir.join("index.html");
    std::fs::write(&html,r#"<div data-composition-id="clip" data-width="16" data-height="16" data-duration="1" data-no-timeline style="background:red"></div>"#).unwrap();
    let opts = Options {
        fps: Some(6.),
        ..Default::default()
    };
    assert_eq!(
        hf.get_compositions(&html, &opts).unwrap()[0].duration_in_frames,
        6
    );
    assert_eq!(hf.select_composition(&html, &opts).unwrap().id, "clip");
    assert_eq!(hfzero::version(), env!("CARGO_PKG_VERSION"));
    let (raw, w, h) = hf.render_still_with_dims(&html, &opts).unwrap();
    assert_eq!((w, h), (16, 16));
    assert_eq!(&raw[..3], &[255, 0, 0]);
    let png = hfzero::encode_png(&raw, w, h).unwrap();
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert!(hfzero::encode_png(&raw, w + 1, h).is_err());
    let out = dir.join("clip.hfz");
    hf.execute(&html, "compile", Some(&out), &opts, |_| {})
        .unwrap();
    let mut count = 0;
    hf.replay(&std::fs::read(out).unwrap(), |i, frame| {
        assert_eq!(i, count);
        assert_eq!(&frame[..4], &[255, 0, 0, 255]);
        count += 1;
    })
    .unwrap();
    assert_eq!(count, 6);
    let mut progress = vec![];
    hf.execute(&html, "render", Some(&dir.join("movie.mp4")), &opts, |e| {
        progress.push(e["progress"].as_f64().unwrap())
    })
    .unwrap();
    assert_eq!(progress.first(), Some(&0.));
    assert_eq!(progress.last(), Some(&1.));
    std::fs::remove_dir_all(dir).unwrap();
}
