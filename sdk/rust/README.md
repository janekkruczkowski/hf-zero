# hfzero

Use the Rust API with an installed HF Zero CLI and CPU binary. The renderer calls the CLI for HTML evaluation. The streaming replay method invokes the native engine directly.

```rust,no_run
use hfzero::{Options,Renderer};
use std::path::Path;
fn main() -> std::io::Result<()> {
    let hf = Renderer::new("src/cli.mjs", "build/hfz-linux-x86_64");
    let source = Path::new("example/index.html");
    let opts = Options::default();
    let scene = hf.select_composition(source, &opts)?;
    println!("{} frames", scene.duration_in_frames);
    hf.render_media(source, Path::new("out.mp4"), &opts)?;
    Ok(())
}
```
