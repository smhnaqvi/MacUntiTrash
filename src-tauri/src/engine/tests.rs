use super::*;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::process::Command;

#[test]
fn startup_scan_includes_data_firmlinks_but_excludes_mounts() {
    let disk = StartupDisk {
        system: 1,
        data: Some(2),
    };
    assert!(disk.allows(Path::new("/System/Applications"), 1));
    assert!(disk.allows(Path::new("/Users/account"), 2));
    assert!(disk.allows(Path::new("/usr/local"), 2));
    assert!(!disk.allows(Path::new("/System/Volumes/Data/Users"), 2));
    assert!(!disk.allows(Path::new("/Volumes/External"), 2));
    assert!(!disk.allows(Path::new("/Users/account/mounted"), 3));
}

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "sg-test-{}-{:?}-{}",
            std::process::id(),
            std::thread::current().id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/make-fixture.py");
        assert!(Command::new("python3")
            .arg(script)
            .arg(&root)
            .status()
            .unwrap()
            .success());
        Self(root)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::set_permissions(
            self.0.join("Workspace/ورودی build/denied"),
            fs::Permissions::from_mode(0o700),
        )
        .unwrap();
        fs::remove_dir_all(&self.0).unwrap();
    }
}
static ACTIVE: AtomicBool = AtomicBool::new(false);

#[test]
fn scan_progress_reports_the_folders_that_were_opened() {
    let fixture = Fixture::new();
    let workspace = fixture.0.join("Workspace");
    let mut folders = Vec::new();
    View::browse_with_progress(&workspace, &workspace, &ACTIVE, &mut |visit| {
        if let Visit::Folder(folder) = visit {
            folders.push(folder.to_path_buf());
        }
    })
    .unwrap();
    assert_eq!(folders.first(), Some(&workspace));
    assert!(folders.iter().any(|folder| folder != &workspace));
    assert!(folders
        .iter()
        .all(|folder| folder.starts_with(&workspace) && folder.is_dir()));
}

#[test]
fn scan_counts_entries_including_hard_links_and_skipped_locations() {
    let f = Fixture::new();
    let dir = f.0.join("progress");
    fs::create_dir_all(dir.join("nested")).unwrap();
    let file = dir.join("nested/local");
    fs::write(&file, b"fixture").unwrap();
    fs::hard_link(&file, dir.join("alias")).unwrap();
    symlink(&file, dir.join("nested/link")).unwrap();
    fs::write(dir.join("cloud.icloud"), b"").unwrap();
    let (mut examined, mut skipped) = (0, 0);
    let view = View::browse_with_progress(&dir, &dir, &ACTIVE, &mut |visit| match visit {
        Visit::Entry(_) => examined += 1,
        Visit::Skipped => skipped += 1,
        Visit::Folder(_) | Visit::FileAllocation { .. } | Visit::Locations { .. } => (),
    })
    .unwrap();
    assert_eq!((examined, skipped), (5, 2));
    assert_eq!(view.skipped + view.links, skipped);
    let output = view.output(1);
    let nested = output["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "nested")
        .unwrap();
    assert_eq!(nested["partial"], 0);
    assert_eq!(nested["skippedLinks"], 1);
}

#[test]
fn startup_allocation_counts_allocated_blocks_once_across_rows() {
    let f = Fixture::new();
    let dir = f.0.join("allocation");
    fs::create_dir_all(dir.join("album")).unwrap();
    fs::create_dir_all(dir.join("exports")).unwrap();
    let photo = dir.join("album/photo");
    fs::write(&photo, vec![7; 16384]).unwrap();
    fs::hard_link(&photo, dir.join("exports/alias")).unwrap();
    symlink(&photo, dir.join("exports/link")).unwrap();
    fs::write(dir.join("exports/offline.icloud"), b"unavailable").unwrap();
    let sparse = dir.join("exports/sparse");
    let file = fs::File::create(&sparse).unwrap();
    file.set_len(1024 * 1024).unwrap();
    let expected =
        512 * (fs::metadata(&photo).unwrap().blocks() + file.metadata().unwrap().blocks());
    let mut activity = crate::ScanActivity::default();
    let view = View::browse_with_progress(Path::new("/"), &dir, &ACTIVE, &mut |visit| {
        activity.observe(visit);
    })
    .unwrap();
    assert_eq!(activity.allocated, expected);
    assert_eq!(activity.skipped, 2);
    assert_eq!(activity.shared_files.len(), 1);
    assert!(activity.locations.is_none()); // Scoped drill-in has no startup queue.
    assert!(view.entries.values().all(|e| !e.selectable));
}

#[test]
fn drill_down_requires_context_and_rejects_mixed_personal_data() {
    let f = Fixture::new();
    let workspace = f.0.join("Workspace");
    let project = workspace.join("ورودی build");
    let top = View::browse(&workspace, &workspace, &ACTIVE).unwrap();
    assert_eq!(top.entries.len(), 1);
    assert!(top.skipped >= 1);
    let view = top.navigate(&project, &ACTIVE).unwrap();
    assert!(view.links > 0);
    assert!(!view.known(&project.join("link")));
    assert!(view.entries[&project.join("sparse")].size.bytes < 100 * 1024 * 1024);
    assert!(view
        .navigate(&project.join("Photos.photoslibrary"), &ACTIVE)
        .is_err());
    assert!(View::browse(
        &project.join("Photos.photoslibrary/Originals"),
        &project.join("Photos.photoslibrary/Originals"),
        &ACTIVE
    )
    .is_err());
    let personal = view.navigate(&project.join("Personal"), &ACTIVE).unwrap();
    assert_eq!(
        personal.entries[&project.join("Personal/incremental")].kind,
        Kind::Folder
    );
    assert_eq!(
        personal.entries[&project.join("Personal/Original film.mov")].kind,
        Kind::File
    );
    let profile = project.join("target/debug");
    let output = profile.join("incremental");
    let mut builds = View::browse(&workspace, &profile, &ACTIVE).unwrap();
    assert_eq!(builds.entries[&output].kind, Kind::Build);
    fs::write(output.join("Only draft.txt"), b"keep").unwrap();
    let report = builds
        .transfer(vec![output.clone()], |_| panic!("Changed tree"))
        .unwrap();
    assert_eq!(report["count"], 0);
    let mixed = builds.navigate(&profile, &ACTIVE).unwrap();
    assert_eq!(mixed.entries[&output].kind, Kind::Folder);
    assert!(mixed.selection(&[output]).is_err());
}
#[test]
fn links_scopes_and_partial_retry() {
    let f = Fixture::new();
    let batch = f.0.join("Batch");
    let first = batch.join("Checked file");
    let second = batch.join("Changed file");
    let alias = batch.join("Hard link");
    fs::hard_link(&first, &alias).unwrap();
    symlink(&f.0, batch.join("Outside")).unwrap();
    let mut view = View::browse(&batch, &batch, &ACTIVE).unwrap();
    let bytes = fs::metadata(&first).unwrap().blocks() * 512;
    assert_eq!(
        view.selection(&[first.clone(), alias.clone()]).unwrap(),
        bytes
    );
    assert!(view.selection(&[first.clone(), first.clone()]).is_err());
    assert!(view.selection(&[batch.clone(), first.clone()]).is_err());
    assert!(view.selection(&[f.0.join("alpha/Studio.app")]).is_err());
    assert!(!view.known(&batch.join("Outside")));
    fs::write(&second, b"changed").unwrap();
    let report = view
        .transfer(vec![first.clone(), second.clone()], |p| {
            fs::rename(p, f.0.join("moved")).map_err(|e| e.to_string())
        })
        .unwrap();
    assert_eq!(report["count"], 1);
    assert_eq!(report["bytes"], bytes);
    assert!(report["results"][1]["error"].is_string());
    assert!(!first.exists() && second.exists() && alias.exists());
    let mut retry = view.navigate(&batch, &ACTIVE).unwrap();
    assert!(retry.selection(&[first]).is_err());
    assert_eq!(
        retry
            .transfer(vec![second], |_| Err("Access denied".into()))
            .unwrap()["count"],
        0
    );
}
#[test]
fn application_identity_and_retained_data() {
    let f = Fixture::new();
    let app = f.0.join("alpha/Studio.app");
    let library = f.0.join("Library");
    let beta = f.0.join("beta/Studio.app");
    let cache = library.join("Caches/org.alpha.studio");
    let prefs = library.join("Preferences/org.alpha.studio.plist");
    let store = library.join("Application Support/org.alpha.studio");
    let shared = library.join("Group Containers/group.org.studio");
    let container = library.join("Containers/org.alpha.studio");
    fs::create_dir_all(&container).unwrap();
    let mut view = View::application(&app, Some(&library), &ACTIVE).unwrap();
    assert_eq!(view.entries.len(), 5);
    assert_eq!(view.entries[&store].kind, Kind::Data);
    assert_eq!(view.entries[&container].kind, Kind::Container);
    assert!(!view.known(&beta) && !view.known(&shared));
    fs::write(cache.join("tile"), b"changed").unwrap();
    let report = view
        .transfer(vec![app.clone(), cache.clone()], |_| {
            panic!("Keep bundle for retry")
        })
        .unwrap();
    assert_eq!(report["count"], 0);
    let mut view = View::application(&app, Some(&library), &ACTIVE).unwrap();
    let report = view
        .transfer(vec![app.clone(), cache.clone()], |p| {
            fs::rename(p, f.0.join(p.file_name().unwrap())).map_err(|e| e.to_string())
        })
        .unwrap();
    assert_eq!(report["count"], 2);
    assert!(prefs.exists() && container.exists() && store.join("only-copy").exists());
    assert!(
        beta.exists()
            && shared.join("Shared project").exists()
            && library.join("Caches/org.beta.studio/tile").exists()
    );
    assert!(!view.entries[&store].selectable);
    fs::write(beta.join("Contents/Uninstall tool"), b"").unwrap();
    let guarded = View::application(&beta, Some(&library), &ACTIVE).unwrap();
    assert!(guarded.entries.values().all(|e| !e.selectable));
}
#[test]
fn stopped_scan_has_no_actionable_result() {
    let f = Fixture::new();
    assert!(View::browse(&f.0, &f.0, &AtomicBool::new(true)).is_err());
}

/// SG_BENCH_FIXTURE is a directory created by make-fixture.py --stress.
#[test]
#[ignore = "requires an explicit synthetic benchmark directory"]
fn profile_fixture() {
    use std::time::{Duration, Instant};
    let root = PathBuf::from(std::env::var("SG_BENCH_FIXTURE").unwrap())
        .canonicalize()
        .unwrap();
    let cancel = AtomicBool::new(false);
    for name in ["Workspace", "Stress"] {
        let path = root.join(name);
        for _ in 0..3 {
            let time = Instant::now();
            let view = View::browse(&path, &path, &cancel).unwrap();
            let rows = view.output(1)["rows"].as_array().unwrap().len();
            println!(
                "engine {name} rows={rows} us={}",
                time.elapsed().as_micros()
            );
        }
    }
    let path = root.join("Stress");
    for _ in 0..3 {
        std::thread::scope(|s| {
            cancel.store(false, Ordering::Relaxed);
            let worker = s.spawn(|| View::browse(&path, &path, &cancel));
            std::thread::sleep(Duration::from_millis(1));
            let time = Instant::now();
            cancel.store(true, Ordering::Relaxed);
            assert!(worker.join().unwrap().is_err());
            println!("engine stop {} us", time.elapsed().as_micros());
        });
    }
}

#[test]
fn shared_blocks_across_reviewed_directories_and_cloud_placeholders() {
    let f = Fixture::new();
    let app = f.0.join("alpha/Studio.app");
    let lib = f.0.join("Library");
    let cache = lib.join("Caches/org.alpha.studio");
    let data = lib.join("Application Support/org.alpha.studio");
    let tile = cache.join("tile");
    fs::hard_link(&tile, data.join("tile alias")).unwrap();
    let view = View::application(&app, Some(&lib), &ACTIVE).unwrap();
    let expected = (fs::metadata(&tile).unwrap().blocks()
        + fs::metadata(data.join("only-copy")).unwrap().blocks())
        * 512;
    assert_eq!(view.selection(&[cache, data]).unwrap(), expected);
    let batch = f.0.join("Batch");
    let cloud = batch.join(".archived.icloud");
    fs::write(&cloud, b"placeholder").unwrap();
    let view = View::browse(&batch, &batch, &ACTIVE).unwrap();
    assert!(view.skipped > 0 && !view.known(&cloud));
}

#[test]
fn library_rescan_requires_same_bundle_identity() {
    let f = Fixture::new();
    let app = f.0.join("alpha/Studio.app");
    let view = View::application(&app, None, &ACTIVE).unwrap();
    assert!(view.same_application());
    fs::copy(
        f.0.join("beta/Studio.app/Contents/Info.plist"),
        app.join("Contents/Info.plist"),
    )
    .unwrap();
    assert!(!view.same_application() && !view.owner_current());
}

#[test]
fn exploration_keeps_only_explicit_picks_and_their_original_snapshot() {
    let f = Fixture::new();
    let root = f.0.join("Batch");
    let child = root.join("Inner");
    fs::create_dir(&child).unwrap();
    let picked = root.join("Checked file");
    let untouched = root.join("Changed file");
    let local_file = child.join("local");
    fs::hard_link(&picked, &local_file).unwrap();
    let parent = View::browse(&root, &root, &ACTIVE).unwrap();
    let mut inner = parent.navigate(&child, &ACTIVE).unwrap();
    inner
        .keep_picks(&parent, std::slice::from_ref(&picked))
        .unwrap();
    assert!(inner.selection(&[untouched]).is_err());
    assert_eq!(
        inner.selection(&[picked.clone(), local_file]).unwrap(),
        fs::metadata(&picked).unwrap().blocks() * 512
    );
    fs::write(&picked, b"changed after original pick").unwrap();
    let mut back = inner.navigate(&root, &ACTIVE).unwrap();
    back.keep_picks(&inner, std::slice::from_ref(&picked))
        .unwrap();
    let receipt = back
        .transfer(vec![picked], |_| panic!("stale pick moved"))
        .unwrap();
    assert_eq!(receipt["count"], 0);
}

#[test]
fn coverage_identifies_the_unreadable_fixture_location() {
    let f = Fixture::new();
    let root = f.0.join("Workspace");
    let view = View::browse(&root, &root, &ACTIVE).unwrap();
    assert!(view.omitted.contains(&root.join("ورودی build/denied")));
}

#[test]
fn failed_offscreen_picks_reopen_only_the_original_location() {
    let f = Fixture::new();
    let root = f.0.join("Batch");
    let inner = root.join("Inner");
    fs::create_dir(&inner).unwrap();
    let edited = root.join("Changed file");
    let missing = root.join("Checked file");
    let paths = vec![edited.clone(), missing.clone()];
    let origin = View::browse(&root, &root, &ACTIVE).unwrap();
    let mut child = origin.navigate(&inner, &ACTIVE).unwrap();
    child.keep_picks(&origin, &paths).unwrap();
    fs::write(&edited, b"new contents").unwrap();
    fs::remove_file(&missing).unwrap();
    let report = child
        .transfer(paths, |_| panic!("Changed pick moved"))
        .unwrap();
    assert_eq!(report["count"], 0);
    assert_eq!(report["results"][0]["inPlace"], true);
    assert_eq!(report["results"][1]["inPlace"], false);
    assert!(child.review_failure(&f.0.join("Library"), &ACTIVE).is_err());
    let retry = child.review_failure(&edited, &ACTIVE).unwrap();
    assert_eq!(retry.folder, root);
    assert!(retry.entries[&edited].selectable && !retry.known(&missing));
}

#[test]
fn moving_a_selected_folder_while_inside_it_returns_to_the_root() {
    let f = Fixture::new();
    let root = f.0.join("Workspace");
    let profile = root.join("ورودی build/target/debug");
    let output = profile.join("incremental");
    let parent = View::browse(&root, &profile, &ACTIVE).unwrap();
    let mut child = parent.navigate(&output, &ACTIVE).unwrap();
    let paths = vec![output.clone()];
    child.keep_picks(&parent, &paths).unwrap();
    let bytes = child.update_selection(&paths).unwrap();
    let receipt = child
        .transfer(paths, |p| {
            fs::rename(p, f.0.join("reviewed output")).map_err(|error| error.to_string())
        })
        .unwrap();
    assert_eq!(receipt["count"], 1);
    assert_eq!(receipt["bytes"], bytes);
    assert_eq!(child.folder, root);
    assert!(!output.exists() && !child.known(&output));
    assert!(root
        .join("ورودی build/Personal/Original film.mov")
        .is_file());
}

/// Returns true only when the transition actually had to walk the target folder.
fn visit(
    navigation: &mut crate::navigation::Navigation,
    current: &mut View,
    target: &Path,
    id: u64,
    picks: &[PathBuf],
) -> bool {
    let load = navigation.begin(current, target, id).unwrap();
    let walked = load.is_some();
    if let Some(cancel) = load {
        let next = View::browse(&current.root, target, &cancel).unwrap();
        navigation.finish_load(id, next).unwrap();
    }
    navigation.activate(current, target, id, picks).unwrap();
    walked
}

#[test]
fn revisits_restore_snapshots_and_preserve_only_current_picks() {
    let f = Fixture::new();
    let root = f.0.join("Batch");
    let a = root.join("Albums");
    let b = root.join("Exports");
    let deep = a.join("Deep");
    fs::create_dir_all(&deep).unwrap();
    fs::create_dir(&b).unwrap();
    let picked = root.join("Checked file");
    let picks = std::slice::from_ref(&picked);
    let mut current = View::browse(&root, &root, &ACTIVE).unwrap();
    let bytes = current.update_selection(picks).unwrap();
    let mut nav = crate::navigation::Navigation::default();
    let route = [&a, &deep, &a, &root, &b, &root, &a, &deep];
    let mut walks = Vec::new();
    for (i, path) in route.into_iter().enumerate() {
        if visit(&mut nav, &mut current, path, i as u64 + 1, picks) {
            walks.push(path.clone());
        }
        assert_eq!(current.selection(picks).unwrap(), bytes);
    }
    assert_eq!(walks, vec![a.clone(), deep.clone(), b.clone()]);
    let refreshed = View::browse(&root, &deep, &ACTIVE).unwrap();
    nav.refresh(&current, &refreshed);
    current = refreshed;
    assert!(!visit(&mut nav, &mut current, &a, 9, &[]));
    assert!(
        current.selection(picks).is_err(),
        "cached parent retained an old pick"
    );
    assert!(!visit(&mut nav, &mut current, &root, 10, &[]));
    assert!(!visit(&mut nav, &mut current, &b, 11, &[]));
}

#[test]
fn superseded_or_invalidated_preparations_cannot_switch_the_active_view() {
    let f = Fixture::new();
    let root = f.0.join("Batch");
    let a = root.join("Albums");
    let b = root.join("Exports");
    fs::create_dir(&a).unwrap();
    fs::create_dir(&b).unwrap();
    let mut current = View::browse(&root, &root, &ACTIVE).unwrap();
    let mut nav = crate::navigation::Navigation::default();
    let first = nav.begin(&current, &a, 1).unwrap().unwrap();
    let late = View::browse(&root, &a, &first).unwrap();
    assert!(visit(&mut nav, &mut current, &b, 2, &[]));
    assert!(first.load(Ordering::Relaxed));
    assert!(nav.finish_load(1, late).is_err());
    assert!(nav.activate(&mut current, &a, 1, &[]).is_err());
    assert_eq!(current.folder, b);
    assert!(!visit(&mut nav, &mut current, &root, 3, &[]));
    assert!(nav.begin(&current, &a, 2).is_err());
    assert!(nav.begin(&current, &a, 4).unwrap().is_some());
    let late = View::browse(&root, &a, &ACTIVE).unwrap();
    nav.invalidate();
    assert!(nav.finish_load(4, late).is_err());
    assert!(visit(&mut nav, &mut current, &b, 5, &[]));
}

#[test]
fn oversized_parent_is_available_for_immediate_back_and_root_stays_pinned() {
    let f = Fixture::new();
    let root = f.0.join("Batch");
    let a = root.join("Albums");
    let deep = a.join("Deep");
    fs::create_dir_all(&deep).unwrap();
    let mut current = View::browse(&root, &root, &ACTIVE).unwrap();
    let mut nav = crate::navigation::Navigation::default();
    assert!(visit(&mut nav, &mut current, &a, 1, &[]));
    // Exercise the real weight policy without creating thousands of disk files.
    current.entries.get_mut(&deep).unwrap().size.shared =
        (0..50_000).map(|ino| ((1, ino), 0)).collect();
    assert!(visit(&mut nav, &mut current, &deep, 2, &[]));
    assert!(!visit(&mut nav, &mut current, &a, 3, &[]));
    assert!(!visit(&mut nav, &mut current, &root, 4, &[]));
}

#[test]
fn refreshing_a_changed_child_invalidates_its_editable_ancestors() {
    let f = Fixture::new();
    let root = f.0.join("Batch");
    let a = root.join("Albums");
    let b = root.join("Exports");
    fs::create_dir(&a).unwrap();
    fs::create_dir(&b).unwrap();
    let mut current = View::browse(&root, &root, &ACTIVE).unwrap();
    let mut nav = crate::navigation::Navigation::default();
    assert!(visit(&mut nav, &mut current, &b, 1, &[]));
    assert!(!visit(&mut nav, &mut current, &root, 2, &[]));
    assert!(visit(&mut nav, &mut current, &a, 3, &[]));
    fs::write(a.join("new"), b"new fixture").unwrap();
    let refreshed = View::browse(&root, &a, &ACTIVE).unwrap();
    nav.refresh(&current, &refreshed);
    current = refreshed;
    assert!(visit(&mut nav, &mut current, &root, 4, &[]));
    assert!(current.entries[&a].size.bytes > 0);
    assert!(!visit(&mut nav, &mut current, &b, 5, &[]));
}

#[test]
fn cache_invalidation_after_a_transfer_does_not_restore_the_removed_item() {
    let f = Fixture::new();
    let root = f.0.join("Batch");
    let child = root.join("Child");
    let moved = child.join("Notes");
    fs::create_dir(&child).unwrap();
    fs::write(&moved, b"fixture").unwrap();
    let mut current = View::browse(&root, &root, &ACTIVE).unwrap();
    let mut nav = crate::navigation::Navigation::default();
    let picks = std::slice::from_ref(&moved);
    assert!(visit(&mut nav, &mut current, &child, 1, &[]));
    assert!(!visit(&mut nav, &mut current, &root, 2, picks));
    nav.invalidate();
    current
        .transfer(vec![moved.clone()], |p| {
            fs::rename(p, f.0.join("Moved fixture")).map_err(|e| e.to_string())
        })
        .unwrap();
    assert!(visit(&mut nav, &mut current, &child, 3, &[]));
    assert!(!current.known(&moved));
}
