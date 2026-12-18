fn main() {
    println!("cargo:rerun-if-changed=src/mac.m");
    cc::Build::new()
        .file("src/mac.m")
        .flag("-fobjc-arc")
        .compile("spaceglance_mac");
    println!("cargo:rustc-link-lib=framework=AppKit");
    tauri_build::build()
}
