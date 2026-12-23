fn main() {
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("Cargo manifest directory");
    println!("cargo:rerun-if-changed=sdk/libsession_probe.dylib");
    println!("cargo:rustc-link-search=native={manifest_dir}/sdk");
    println!("cargo:rustc-link-lib=dylib=session_probe");
    tauri_build::build();
}
