fn main() {
    println!("cargo:rerun-if-changed=src/mac.m");
    cc::Build::new()
        .file("src/mac.m")
        .flag("-fobjc-arc")
        .compile("spaceglance_mac");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=Security");
    println!("cargo:rustc-check-cfg=cfg(spaceglance_auth)");
    println!("cargo:rerun-if-env-changed=SPACEGLANCE_AUTH_LIB");
    println!("cargo:rerun-if-env-changed=SPACEGLANCE_GOOGLE_SCHEME");
    if let Ok(dir) = std::env::var("SPACEGLANCE_AUTH_LIB") {
        let scheme = std::env::var("SPACEGLANCE_GOOGLE_SCHEME").expect("Missing Google URL scheme");
        println!("cargo:rustc-env=SPACEGLANCE_GOOGLE_SCHEME={scheme}");
        println!("cargo:rustc-cfg=spaceglance_auth");
        println!("cargo:rerun-if-changed={dir}/libSpaceGlanceAuth.dylib");
        println!("cargo:rustc-link-search=native={dir}");
        println!("cargo:rustc-link-lib=dylib=SpaceGlanceAuth");
    } else if std::env::var("PROFILE").as_deref() == Ok("release") {
        panic!("Use the signed release script with Firebase configured");
    }
    tauri_build::build()
}
