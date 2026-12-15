use std::process::Command;

fn main() {
    println!("cargo:rerun-if-env-changed=PKG_CONFIG_PATH");
    println!("cargo:rerun-if-env-changed=PKG_CONFIG_SYSROOT_DIR");

    if let Ok(output) = Command::new("pkg-config")
        .args(["--libs-only-L", "--libs-only-l", "libturbojpeg"])
        .output()
        && output.status.success()
        && let Ok(flags) = String::from_utf8(output.stdout)
    {
        let mut linked = false;
        for token in flags.split_whitespace() {
            if let Some(path) = token.strip_prefix("-L")
                && !path.is_empty()
            {
                println!("cargo:rustc-link-search=native={path}");
            } else if let Some(lib) = token.strip_prefix("-l")
                && !lib.is_empty()
            {
                println!("cargo:rustc-link-lib={lib}");
                linked = true;
            }
        }
        if linked {
            return;
        }
    }

    println!("cargo:rustc-link-lib=turbojpeg");
}
