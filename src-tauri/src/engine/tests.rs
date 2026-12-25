use super::*;
use crate::navigation::Preparation;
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

#[test]
fn startup_permission_is_separate_from_custom_and_saved_scopes() {
    // Parsing history and preferences must never open the native disk picker.
    let full = Access::parse(Some("full"), vec![]).unwrap();
    assert!(matches!(full, Access::Full));
    assert_eq!(full.label(), "Full Disk Access requested");
    assert_eq!(full.display_label(), "Startup Disk · Read-only");
    assert!(full.roots().is_none());
    assert!(Access::parse(Some("custom"), vec!["/".into()]).is_err());
    assert!(Access::parse(Some("startup"), vec![]).is_err());
    for mode in ["limited", "custom"] {
        let scope = Access::parse(Some(mode), vec!["/Users/Fixture".into()]).unwrap();
        let roots = scope.roots().unwrap();
        let live = scope.authorize_scan().unwrap().unwrap();
        assert_eq!(live.roots(), Some(roots));
    }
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
    assert!(!folders[1..].contains(&workspace));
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
        Visit::Scope(_) | Visit::Folder(_) | Visit::FileAllocation { .. } | Visit::Locations { .. } => (),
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
fn live_folder_groups_count_blocks_in_walk_order_and_resume_the_outer_total() {
    let f = Fixture::new();
    let scope = f.0.join("grouped");
    let projects = scope.join("pRoJeCtS");
    let first = projects.join("Zeta");
    let second = projects.join("Alpha");
    fs::create_dir_all(first.join("src/features")).unwrap();
    fs::create_dir_all(second.join("assets")).unwrap();
    let top = scope.join("00-top-file");
    let shared = first.join("src/features/shared");
    let second_only = second.join("assets/private");
    let sparse = second.join("assets/sparse");
    fs::write(&top, vec![1; 8192]).unwrap();
    fs::write(&shared, vec![2; 16384]).unwrap();
    fs::write(&second_only, vec![3; 4096]).unwrap();
    fs::hard_link(&shared, second.join("assets/alias")).unwrap();
    symlink(&shared, second.join("assets/link")).unwrap();
    fs::write(second.join("assets/offline.icloud"), b"unavailable").unwrap();
    fs::File::create(&sparse).unwrap().set_len(1024 * 1024).unwrap();
    fs::write(scope.join("zz-after"), b"after").unwrap();
    let blocks = |path: &Path| fs::metadata(path).unwrap().blocks() * 512;
    let first_bytes = blocks(&shared);
    let second_bytes = blocks(&sparse) + blocks(&second_only);
    let mut activity = crate::ScanActivity::default();
    let mut samples = Vec::new();
    View::browse_with_progress(&scope, &scope, &ACTIVE, &mut |visit| {
        let directory = matches!(visit, Visit::Folder(_));
        let entry = matches!(visit, Visit::Entry(_));
        let observed = activity.observe(visit).map(Path::to_owned);
        if let Some(group) = activity.group() {
            samples.push((directory, entry, observed, group.path.to_owned(), group.allocated));
        }
    })
    .unwrap();
    assert!(samples.iter().any(|(opened, _, observed, group, bytes)|
        *opened && observed.as_deref() == Some(first.join("src/features").as_path()) &&
        group == &first && *bytes == 0));
    assert!(samples.iter().any(|(opened, _, observed, group, bytes)|
        *opened && observed.as_deref() == Some(second.as_path()) && group == &second && *bytes == 0));
    for (group, measured) in [(&first, first_bytes), (&second, second_bytes)] {
        assert_eq!(
            samples.iter().filter(|sample| &sample.3 == group).map(|sample| sample.4).max(),
            Some(measured),
        );
    }
    assert!(samples.iter().any(|(_, entry, observed, group, bytes)|
        *entry && observed.as_deref() == Some(scope.as_path()) && group == &scope &&
        *bytes == blocks(&top) + first_bytes + second_bytes));
    assert_eq!(activity.allocated, 0); // Independent folder scans retain the legacy metric.
    assert_eq!(activity.skipped, 2);
}

#[test]
fn live_group_paths_are_opened_branches_inside_the_traversal_scope() {
    let mut activity = crate::ScanActivity::default();
    let root = Path::new("/");
    let selected = Path::new("/Users/example/Projects/nabshop/src");
    activity.observe(Visit::Scope(selected));
    activity.observe(Visit::Folder(selected));
    activity.observe(Visit::Folder(&selected.join("features")));
    assert_eq!(activity.group().unwrap().path, selected);

    activity.observe(Visit::Scope(root));
    activity.observe(Visit::Entry(root));
    activity.observe(Visit::FileAllocation { bytes: 4096, shared: None, startup: true });
    assert!(activity.group().is_none());
    for folder in ["/Users", "/Users/example", "/Users/example/Documents"] {
        activity.observe(Visit::Folder(Path::new(folder)));
    }
    let group = activity.group().unwrap();
    assert_eq!(group.path, Path::new("/Users/example/Documents"));
    assert_eq!(group.allocated, 0); // A top-level file wasn't measured under Documents.
    activity.observe(Visit::Entry(root));
    assert!(activity.group().is_none());
    for folder in ["/Applications", "/Applications/Utilities", "/Applications/Utilities/Clock.app"] {
        activity.observe(Visit::Folder(Path::new(folder)));
    }
    assert_eq!(activity.group().unwrap().path, Path::new("/Applications/Utilities/Clock.app"));
}

#[test]
fn live_group_prefers_nested_projects_and_resumes_the_outer_project() {
    let mut activity = crate::ScanActivity::default();
    let root = Path::new("/Demo");
    let archive = root.join("Projects/Archive");
    let project = archive.join("Projects/nabshop");
    activity.observe(Visit::Scope(root));
    for folder in [root, &root.join("Projects"), &archive] {
        activity.observe(Visit::Folder(folder));
    }
    activity.observe(Visit::FileAllocation { bytes: 4096, shared: None, startup: false });
    for folder in [&archive.join("Projects"), &project, &project.join("src")] {
        activity.observe(Visit::Folder(folder));
    }
    activity.observe(Visit::FileAllocation { bytes: 8192, shared: None, startup: false });
    let group = activity.group().unwrap();
    assert_eq!(group.path, project.as_path());
    assert_eq!(group.allocated, 8192);

    activity.observe(Visit::Entry(&archive));
    let group = activity.group().unwrap();
    assert_eq!(group.path, archive.as_path());
    assert_eq!(group.allocated, 12288);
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
fn late_entry_invalidates_transfer_measurement() {
    for changed_pass in [1, 2] {
        let f = Fixture::new();
        let library = f.0.join("Library");
        let cache = library.join("Caches/org.alpha.studio");
        let view = View::application(&f.0.join("alpha/Studio.app"), Some(&library), &ACTIVE).unwrap();
        let reviewed = &view.entries[&cache];
        assert!(reviewed.selectable);

        let late = cache.join("only-copy.txt");
        let mut pass = 0;
        let mut report = |visit: Visit<'_>| {
            if matches!(visit, Visit::Folder(folder) if folder == cache.as_path()) {
                pass += 1;
            }
            // The parent listing is already exhausted when its first child is visited.
            if matches!(visit, Visit::Entry(parent) if parent == cache.as_path())
                && pass == changed_pass
                && !late.exists()
            {
                fs::write(&late, b"personal").unwrap();
            }
        };
        let current = measure_for_transfer(&cache, &mut report);
        assert_eq!(fs::read(&late).unwrap(), b"personal");
        assert_ne!(
            current.as_ref().ok(),
            Some(&reviewed.size),
            "transfer would include a file added after listing on pass {changed_pass}"
        );
    }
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
fn replacing_a_reviewed_file_with_symlink_does_not_move_its_target() {
    let fixture = Fixture::new();
    let batch = fixture.0.join("Batch");
    let reviewed = batch.join("Checked file");
    let original = fixture.0.join("original fixture file");
    let protected = fixture.0.join("Workspace/ورودی build/Personal/Original film.mov");
    let before = fs::read(&protected).unwrap();
    let mut view = View::browse(&batch, &batch, &ACTIVE).unwrap();
    fs::rename(&reviewed, &original).unwrap();
    symlink(&protected, &reviewed).unwrap();

    let result = view
        .transfer(vec![reviewed.clone()], |_| panic!("substituted path was moved"))
        .unwrap();
    assert_eq!(result["count"], 0);
    assert_eq!(result["results"][0]["inPlace"], false);
    assert_eq!(fs::read_link(&reviewed).unwrap(), protected);
    assert_eq!(fs::read(protected).unwrap(), before);
    assert!(original.is_file());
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
fn transfer_validates_the_selected_bundle_with_one_pair_of_walks() {
    let f = Fixture::new();
    let app = f.0.join("alpha/Studio.app");
    let mut view = View::application(&app, None, &ACTIVE).unwrap();
    let mut bundle_walks = 0;

    let receipt = view
        .transfer_with_progress(
            vec![app.clone()],
            |path| fs::rename(path, f.0.join("Moved.app")).map_err(|error| error.to_string()),
            &mut |visit| {
                if matches!(visit, Visit::Folder(folder) if folder == app.as_path()) {
                    bundle_walks += 1;
                }
            },
        )
        .unwrap();

    assert_eq!(receipt["count"], 1);
    assert_eq!(bundle_walks, 2);
}

#[test]
fn retry_keeps_changed_bundle_out_of_trash_even_with_a_retained_pick() {
    for (new_file, selectable) in [("Updated data", true), ("Uninstall tool", false)] {
        let f = Fixture::new();
        let app = f.0.join("alpha/Studio.app");
        let library = f.0.join("Library");
        let cache = library.join("Caches/org.alpha.studio");
        let mut old = View::application(&app, Some(&library), &ACTIVE).unwrap();
        let failed = old
            .transfer(vec![cache.clone()], |_| Err("Access denied".into()))
            .unwrap();
        assert_eq!(failed["count"], 0);

        fs::write(app.join("Contents").join(new_file), b"synthetic").unwrap();
        let mut next = old.review_failure(&cache, &ACTIVE).unwrap();
        assert_eq!(next.entries[&app].selectable, selectable);
        next.keep_picks(&old, std::slice::from_ref(&app)).unwrap();

        let receipt = next.transfer(vec![app], |_| Ok(())).unwrap();
        assert_eq!(receipt["count"], 0);
        assert_eq!(receipt["results"][0]["inPlace"], true);
    }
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
    assert!(!view.same_application() && !view.owner_current(&mut |_| {}));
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
    let walked = match navigation.begin(current, target, id, false, None).unwrap() {
        Preparation::Cached => false,
        Preparation::Load(cancel) => {
            let next = View::browse(&current.root, target, &cancel).unwrap();
            navigation.finish_load(id, next).unwrap();
            true
        }
        Preparation::ReloadRequired => panic!("unexpected eviction"),
    };
    navigation.activate(current, target, id, picks, None).unwrap();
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
    let Preparation::Load(first) = nav.begin(&current, &a, 1, false, None).unwrap() else {
        panic!("expected first load");
    };
    let late = View::browse(&root, &a, &first).unwrap();
    assert!(visit(&mut nav, &mut current, &b, 2, &[]));
    assert!(first.load(Ordering::Relaxed));
    assert!(nav.finish_load(1, late).is_err());
    assert!(nav.activate(&mut current, &a, 1, &[], None).is_err());
    assert_eq!(current.folder, b);
    assert!(!visit(&mut nav, &mut current, &root, 3, &[]));
    assert!(nav.begin(&current, &a, 2, false, None).is_err());
    assert!(matches!(
        nav.begin(&current, &a, 4, false, None).unwrap(),
        Preparation::Load(_)
    ));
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
    assert!(nav.refresh(&current, &refreshed));
    current = refreshed;
    assert!(matches!(
        nav.begin(&current, &root, 4, false, None).unwrap(),
        Preparation::ReloadRequired
    ));
    let Preparation::Load(cancel) = nav.begin(&current, &root, 5, true, None).unwrap() else {
        panic!("expected explicit reload of the invalidated ancestor");
    };
    let next = View::browse(&root, &root, &cancel).unwrap();
    nav.finish_load(5, next).unwrap();
    nav.activate(&mut current, &root, 5, &[], None).unwrap();
    assert!(current.entries[&a].size.bytes > 0);
    assert!(!visit(&mut nav, &mut current, &b, 6, &[]));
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

#[test]
fn file_types_cover_nested_files_and_keep_packages_and_links_single() {
    let fixture = Fixture::new();
    let root = fixture.0.join("File Types");
    let footage = root.join("A/Footage");
    let other = root.join("B");
    let library = other.join("Family.photoslibrary");
    fs::create_dir_all(&footage).unwrap();
    fs::create_dir_all(library.join("Originals")).unwrap();
    let movie = footage.join("رودخانه.MOV");
    let clip = other.join("clip.mp4");
    let original = library.join("Originals/photo.jpg");
    for (path, len) in [(&movie, 32_768), (&clip, 65_536), (&original, 16_384)] {
        fs::write(path, vec![7; len]).unwrap();
    }
    fs::hard_link(&movie, other.join("same-inode.zip")).unwrap();
    symlink(&movie, other.join("link.mov")).unwrap();
    let view = View::browse(&root, &root, &ACTIVE).unwrap();
    let output = view.output(1);
    let groups = output["fileTypes"].as_array().unwrap();
    let bytes = |path| fs::metadata(path).unwrap().blocks() * 512;
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0]["label"], "Videos");
    assert_eq!(groups[0]["count"], 2);
    assert_eq!(groups[0]["bytes"], bytes(&clip) + bytes(&movie));
    assert_eq!(groups[0]["items"][0]["path"], json!(clip));
    assert_eq!(groups[1]["label"], "Packages");
    assert_eq!(groups[1]["count"], 1);
    assert_eq!(groups[1]["bytes"], bytes(&original));
    assert_eq!(groups[1]["items"][0]["path"], json!(library));
    assert!(!view.known_type_item(&original));
    assert!(!view.known_type_item(&other.join("same-inode.zip")));
    assert!(!view.known_type_item(&other.join("link.mov")));
    assert!(view.selection(std::slice::from_ref(&movie)).is_err());

    view.check_type_destination(&footage, &movie).unwrap();
    let mut parent = View::browse(&root, &footage, &ACTIVE).unwrap();
    assert_eq!(parent.folder, footage);
    assert!(parent.entries[&movie].selectable);
    let renamed = footage.join("moved.mov");
    let receipt = parent
        .transfer(vec![movie.clone()], |path| {
            fs::rename(path, &renamed).map_err(|error| error.to_string())
        })
        .unwrap();
    assert_eq!(receipt["count"], 1);
    assert!(parent.output(2)["fileTypes"].is_null());
    fs::write(&movie, b"replacement").unwrap();
    assert!(!view.known_type_item(&movie));
    assert!(view
        .check_type_destination(&footage, &movie)
        .is_err());
}

#[test]
fn file_types_bound_the_list_without_truncating_the_totals() {
    let mut index = FileIndex::default();
    for number in 1..=300 {
        index.record_file(
            Path::new(&format!("/library/{number}.pdf")),
            number,
            (1, number),
        );
    }
    let category = index.finish()[0].output();
    let items = category["items"].as_array().unwrap();
    assert_eq!(items.len(), 250);
    assert_eq!(items.first().unwrap()["bytes"], 300);
    assert_eq!(items.last().unwrap()["bytes"], 51);
    assert_eq!(category["count"], 300);
    assert_eq!(category["bytes"], 45_150);
}

#[test]
fn finder_location_is_limited_to_the_current_folder_identity() {
    let fixture = Fixture::new();
    let root = fixture.0.join("Location");
    let child = root.join("Current folder");
    fs::create_dir_all(&child).unwrap();
    let view = View::browse(&root, &child, &ACTIVE).unwrap();
    assert!(view.current_location(&child));
    assert!(!view.current_location(&root));

    fs::rename(&child, root.join("Original folder")).unwrap();
    fs::create_dir(&child).unwrap();
    assert!(!view.current_location(&child));
}

#[test]
fn scoped_mac_scan_never_visits_siblings_or_allows_up_outside_scope() {
    let temp = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("sg-access-{}", std::process::id()));
    let chosen = temp.join("chosen");
    let child = chosen.join("child");
    let other = temp.join("other");
    fs::create_dir(&temp).unwrap();
    fs::create_dir_all(&child).unwrap();
    fs::create_dir(&other).unwrap();
    fs::write(child.join("example"), b"fixture").unwrap();
    symlink(&other, chosen.join("link")).unwrap();
    let access = Access::custom(vec![chosen.clone(), child.clone(), chosen.clone()]).unwrap();
    assert_eq!(access.roots().unwrap(), vec![chosen.clone()]);
    assert!(Access::custom(vec![chosen.join("link")]).is_err());
    assert!(Access::custom(vec![]).is_err());
    assert!(Access::custom(vec!["/".into()]).is_err());
    assert!(Access::parse(None, vec![]).is_err());
    assert!(Access::Limited.check(&temp).is_err());
    let cancel = AtomicBool::new(false);
    let mut visited = vec![];
    let root = Path::new("/");
    let view = View::browse_scoped(
        root,
        root,
        &cancel,
        &mut |event| {
            if let Visit::Folder(folder) = event {
                visited.push(folder.to_owned());
            }
        },
        access,
    )
    .unwrap();
    assert!(visited.contains(&child));
    assert!(!visited.contains(&other));
    assert_eq!(view.entries.len(), 1);
    assert!(!view.entries[&chosen].selectable);
    let sub = view.navigate(&chosen, &cancel).unwrap();
    assert!(sub.navigate(&temp, &cancel).is_err());
    assert!(sub.navigate(&other, &cancel).is_err());
    assert_eq!(sub.navigate(root, &cancel).unwrap().entries.len(), 1);
    let missing = temp.join("missing");
    let incremental = temp.join("target/debug/incremental");
    fs::create_dir_all(&incremental).unwrap();
    fs::create_dir(temp.join("target/debug/.fingerprint")).unwrap();
    fs::write(temp.join("Cargo.toml"), "").unwrap();
    fs::write(temp.join("target/CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55").unwrap();
    assert!(build_output(&incremental, root));
    let limited = Access::parse(Some("custom"), vec![incremental.clone(), missing.clone(), chosen.join("link")]).unwrap();
    let partial = View::browse_scoped(root, root, &cancel, &mut |_| {}, limited).unwrap();
    assert!(partial.entries[&incremental].kind == Kind::Folder);
    assert_eq!(partial.entries.len(), 1);
    assert_eq!(partial.skipped, 2);
    assert!(partial.unavailable_roots.contains(&missing));
    assert!(partial.unavailable_roots.contains(&chosen.join("link")));
    assert!(Access::parse(Some("custom"), vec![temp.join("../escape")]).is_err());
    fs::remove_dir_all(temp).unwrap();
}

#[test]
fn startup_index_matches_live_listing_and_refresh_supersedes_old_snapshot() {
    let fixture = Fixture::new();
    let top = fixture.0.join("indexed");
    let folder = top.join("child");
    let nested = folder.join("inner");
    fs::create_dir_all(&nested).unwrap();
    fs::write(folder.join("a.txt"), vec![1; 8192]).unwrap();
    fs::hard_link(folder.join("a.txt"), nested.join("b.mp4")).unwrap();
    fs::write(nested.join("missing.icloud"), []).unwrap();
    symlink(&top, nested.join("link")).unwrap();
    symlink(&top, nested.join("alias.icloud")).unwrap();
    assert!(Command::new("/usr/bin/mkfifo").arg(nested.join("fifo")).status().unwrap().success());
    let package = folder.join("Example.app");
    fs::create_dir_all(package.join("Contents")).unwrap();
    fs::write(package.join("Contents/data"), vec![1; 4096]).unwrap();
    let root = Path::new("/");
    let access = Access::custom(vec![top.clone()]).unwrap();
    let view = View::browse_scoped(root, root, &ACTIVE, &mut |_| {}, access.clone()).unwrap();
    let catalog = view.catalog.as_ref().unwrap();
    for path in [&top, &folder, &nested] {
        let cached = catalog.load(path, access.clone(), &ACTIVE).unwrap().unwrap();
        let live = View::browse_scoped(root, path, &ACTIVE, &mut |_| {}, access.clone()).unwrap();
        for field in ["rows", "fileTypes", "links", "skipped", "omitted"] {
            assert_eq!(cached.output(1)[field], live.output(1)[field], "{path:?} {field}");
        }
        assert!(cached.entries.values().all(|row| !row.selectable));
    }
    assert!(catalog.load(&package, access.clone(), &ACTIVE).unwrap().is_none());
    assert!(catalog.load(&fixture.0, access.clone(), &ACTIVE).is_err());
    let old = catalog.load(&folder, access.clone(), &ACTIVE).unwrap().unwrap();
    fs::write(nested.join("new.txt"), "new").unwrap();
    let snapshot = catalog.load(&nested, access.clone(), &ACTIVE).unwrap().unwrap();
    assert!(!snapshot.known(&nested.join("new.txt")));
    let refreshed = old.navigate(&folder, &ACTIVE).unwrap();
    let mut nav = crate::navigation::Navigation::default();
    nav.refresh(&old, &refreshed);
    assert!(nav.catalog(&refreshed, &top).is_none());
    assert!(nav.catalog(&refreshed, &folder).is_none());
    for (id, path) in [(1, &top), (2, &folder)] {
        assert!(matches!(nav.begin(&refreshed, path, id, false, None).unwrap(),
            crate::navigation::Preparation::ReloadRequired));
    }
    let latest = nav.catalog(&refreshed, &nested).unwrap().load(&nested, access.clone(), &ACTIVE).unwrap().unwrap();
    assert!(latest.known(&nested.join("new.txt")));
    fs::rename(&nested, folder.join("old")).unwrap();
    fs::create_dir(&nested).unwrap();
    assert!(catalog.load(&nested, access, &ACTIVE).is_err());
}

#[test]
fn startup_pages_preserve_sort_focus_map_and_read_only_scope() {
    let fixture = Fixture::new();
    let top = fixture.0.join("paged");
    fs::create_dir(&top).unwrap();
    for i in 0..215 {
        fs::write(top.join(format!("item-{i:03}")), vec![1; 4096]).unwrap();
    }
    let access = Access::custom(vec![top.clone()]).unwrap();
    let root = Path::new("/");
    let overview = View::browse_scoped(root, root, &ACTIVE, &mut |_| {}, access.clone()).unwrap();
    let mut view = overview.catalog.unwrap().load(&top, access, &ACTIVE).unwrap().unwrap();
    view.omitted = vec![top.join("item-001"), top.join("missing")];
    let first = view.output(1);
    assert_eq!(first["rows"].as_array().unwrap().len(), 100);
    assert_eq!(first["paging"]["count"], 215);
    let get = |args| view.listing(&serde_json::from_value(args).unwrap());
    let last = get(json!({"focus":top.join("item-214"),"ascending":true}));
    assert_eq!(last["paging"]["page"], 2);
    assert_eq!(last["paging"]["omitted"], json!([top.join("missing")]));
    assert_eq!(last["rows"].as_array().unwrap().len(), 15);
    assert_eq!(get(json!({"others":true}))["rows"][0]["name"], "item-006");
    assert!(view.selection(&[top.join("item-214")]).is_err());

    // Exactly one of the first six remains on the boundary. All other
    // positive rows except the largest are below 0.1% of the 1,000,000 total.
    for (i, entry) in view.entries.values_mut().enumerate() {
        entry.size.bytes = match i {
            0 => 998_788,
            1 => 1_000,
            2 => 0,
            _ => 1,
        };
    }
    let get = |args| view.listing(&serde_json::from_value(args).unwrap());
    let main = get(json!({}));
    assert_eq!(main["paging"]["count"], 215);
    assert_eq!(main["paging"]["total"], 1_000_000);
    assert_eq!(main["paging"]["visibleCount"], 3);
    assert_eq!(main["paging"]["leading"].as_array().unwrap().len(), 2);
    assert_eq!(main["rows"][2]["bytes"], 0);
    assert_eq!(get(json!({"ascending":true}))["rows"][0]["bytes"], 0);
    assert_eq!(get(json!({"others":true,"page":2}))["rows"].as_array().unwrap().len(), 12);
    for ascending in [false, true] {
        let opened = get(json!({"ascending":ascending,"focus":top.join("item-214")}));
        assert_eq!(opened["paging"]["visibleCount"], 4);
        assert_eq!(opened["rows"][if ascending { 1usize } else { 2usize }]["name"], "item-214");
    }

    // In ascending order a retained small row shifts every page boundary.
    for (i, entry) in view.entries.values_mut().enumerate() {
        entry.size.bytes = if i < 201 { 1000 } else { 1 };
    }
    let get = |args| view.listing(&serde_json::from_value(args).unwrap());
    let revealed = top.join("item-214");
    let second = get(json!({"ascending":true,"revealed":revealed,"page":1}));
    assert_eq!(second["paging"]["visibleCount"], 202);
    assert_eq!(second["rows"][0]["name"], "item-099");
    let regular = get(json!({"ascending":true,"revealed":revealed,"focus":top.join("item-000")}));
    assert_eq!(regular["rows"][0]["name"], "item-214");
    let replaced = get(json!({"ascending":true,"revealed":revealed,"focus":top.join("item-213")}));
    assert_eq!(replaced["paging"]["visibleCount"], 202);
    assert_eq!(replaced["rows"][0]["name"], "item-213");
}

#[test]
fn missing_index_keeps_warm_parent_and_unchanged_refresh_preserves_parent_lookup() {
    use crate::navigation::{Navigation, Preparation};
    let fixture = Fixture::new();
    let parent = fixture.0.join("parent");
    let child = parent.join("empty");
    fs::create_dir_all(&child).unwrap();
    let access = Access::custom(vec![parent.clone()]).unwrap();
    let root = Path::new("/");
    let overview = View::browse_scoped(root, root, &ACTIVE, &mut |_| {}, access.clone()).unwrap();
    let index = overview.catalog.clone().unwrap();
    let old = index.load(&child, access.clone(), &ACTIVE).unwrap().unwrap();
    let fresh = old.navigate(&child, &ACTIVE).unwrap();
    let mut nav = Navigation::default();
    let mut pinned = overview;
    nav.begin(&pinned, &parent, 1, false, None).unwrap();
    nav.finish_load(1, index.load(&parent, access.clone(), &ACTIVE).unwrap().unwrap()).unwrap();
    nav.activate(&mut pinned, &parent, 1, &[], None).unwrap();
    assert!(!nav.refresh(&old, &fresh));
    assert!(nav.catalog(&fresh, &parent).unwrap().load(&parent, access.clone(), &ACTIVE).unwrap().is_some());

    let mut nav = Navigation::default();
    let mut current = index.load(&parent, access, &ACTIVE).unwrap().unwrap();
    current.catalog = None;
    assert!(matches!(nav.begin(&current, &child, 1, false, None).unwrap(), Preparation::ReloadRequired));
    assert!(matches!(nav.begin(&current, &child, 2, true, None).unwrap(), Preparation::Load(_)));
    nav.finish_load(2, fresh).unwrap();
    nav.activate(&mut current, &child, 2, &[], None).unwrap();
    assert!(matches!(nav.begin(&current, &parent, 3, false, None).unwrap(), Preparation::Cached));
    nav.activate(&mut current, &parent, 3, &[], None).unwrap();
    assert_eq!(current.captured_at, None, "indexed parent has no known completion time");
    assert!(matches!(nav.begin(&current, &child, 4, false, None).unwrap(), Preparation::Cached));
}

#[test]
fn explicit_missing_child_scan_invalidates_changed_parent_and_refresh_recovers_expired_index() {
    use crate::navigation::{Navigation, Preparation};
    let fixture = Fixture::new();
    let parent = fixture.0.join("parent");
    let child = parent.join("child");
    let inner = child.join("inner");
    fs::create_dir_all(&inner).unwrap();
    let access = Access::custom(vec![parent.clone()]).unwrap();
    let mut current = View::browse_scoped(Path::new("/"), &parent, &ACTIVE, &mut |_| {}, access.clone()).unwrap();
    current.catalog = None;
    let mut nav = Navigation::default();
    fs::write(inner.join("added"), vec![1; 8192]).unwrap();
    nav.begin(&current, &child, 1, true, None).unwrap();
    nav.finish_load(1, current.navigate(&child, &ACTIVE).unwrap()).unwrap();
    nav.activate(&mut current, &child, 1, &[], None).unwrap();
    assert!(matches!(nav.begin(&current, &parent, 2, false, None).unwrap(), Preparation::ReloadRequired));

    for i in 0..12 {
        let sibling = parent.join(format!("other-{i}"));
        fs::create_dir(&sibling).unwrap();
        let mut missing = View::browse_scoped(Path::new("/"), &sibling, &ACTIVE, &mut |_| {}, access.clone()).unwrap();
        missing.catalog = None;
        nav.refresh(&missing, &missing);
    }
    assert!(nav.catalog(&current, &inner).is_none());
    let fresh = current.navigate(&child, &ACTIVE).unwrap();
    assert!(!nav.refresh(&current, &fresh));
    assert!(nav.catalog(&fresh, &inner).unwrap().load(&inner, access.clone(), &ACTIVE).unwrap().is_some());
    let mut unavailable = View::browse_scoped(Path::new("/"), &parent, &ACTIVE, &mut |_| {}, access.clone()).unwrap();
    unavailable.catalog = None;
    nav.refresh(&unavailable, &unavailable);
    nav.refresh(&current, &fresh);
    let mut failed = fresh.navigate(&child, &ACTIVE).unwrap();
    failed.catalog = None;
    assert!(!nav.refresh(&fresh, &failed));
    assert!(nav.catalog(&failed, &inner).unwrap().load(&inner, access, &ACTIVE).unwrap().is_some());
}

#[test]
fn last_scan_reopens_without_touching_missing_folders() {
    let f = Fixture::new();
    let dir = f.0.join("history");
    let top = f.0.join("Users");
    let sub = top.join("Test");
    fs::create_dir_all(&sub).unwrap();
    let item = sub.join("sample.txt");
    fs::write(&item, vec![0; 8192]).unwrap();
    let access = Access::custom(vec![top.clone()]).unwrap();
    let root = Path::new("/");
    let mut scan = View::browse_scoped(root, root, &ACTIVE, &mut |_| {}, access.clone()).unwrap();
    scan.startup_scan = Some(json!({"completedAt":1000,"examined":3,"allocated":8192,"seconds":1}));
    scan.volume_snapshot = Some(json!({"total":12345}));
    {
        let history = History::open(dir.clone()).unwrap();
        assert!(history.save(&scan).is_err());
        history.configure(Some(true), false).unwrap();
        history.save(&scan).unwrap();
        assert!(History::open(dir.clone()).is_err());
        assert_eq!(
            fs::metadata(dir.join("last.sqlite")).unwrap().mode() & 0o777,
            0o600
        );
        scan.catalog = None;
        assert!(history.save(&scan).is_err());
    }
    drop(scan);
    fs::rename(&top, f.0.join("Moved")).unwrap();
    let history = History::open(dir.clone()).unwrap();
    assert_eq!(history.status(Some(&access))["last"]["examined"], 3);
    assert!(history.restore(Access::Full).is_err());
    assert!(history.restore(Access::Limited).is_err());
    let mut view = history.restore(access.clone()).unwrap();
    assert_eq!(view.volume_snapshot.as_ref().unwrap()["total"], 12345);
    assert!(view.saved_at.is_some());
    assert_eq!(view.captured_at, None);
    assert!(view.known_type_item(&item));
    assert!(!view.saved_item_matches(&item));
    view.check_destination(&top).unwrap();
    let mut nav = crate::navigation::Navigation::default();
    for (id, path) in [(1, &top), (2, &sub)] {
        assert!(matches!(
            nav.begin(&view, path, id, false, None).unwrap(),
            Preparation::Load(_)
        ));
        let next = nav
            .catalog(&view, path)
            .unwrap()
            .load(path, access.clone(), &ACTIVE)
            .unwrap()
            .unwrap();
        nav.finish_load(id, next).unwrap();
        nav.activate(&mut view, path, id, &[], None).unwrap();
    }
    let child = view;
    assert!(child.saved_at.is_some());
    assert!(child.known(&item));
    assert!(child.selection(&[item.clone()]).is_err());
    assert!(!child.saved_item_matches(&item));
    drop(child);
    drop(nav);
    fs::write(dir.join("last.sqlite"), b"corrupt").unwrap();
    assert!(history.restore(access.clone()).is_err());
    assert_eq!(history.status(Some(&access))["invalid"], true);
    history.configure(Some(false), false).unwrap();
    assert!(!dir.join("last.sqlite").exists());
    assert_eq!(history.status(Some(&access))["enabled"], false);
}

#[test]
fn history_replaces_only_completed_results_and_respects_scope() {
    let f = Fixture::new();
    let top = f.0.join("sample");
    fs::create_dir(&top).unwrap();
    let dir = f.0.join("history");
    let store = History::open(dir.clone()).unwrap();
    let access = Access::custom(vec![top.clone()]).unwrap();
    let root = Path::new("/");
    let mut scan = View::browse_scoped(root, root, &ACTIVE, &mut |_| {}, access.clone()).unwrap();
    store.configure(Some(true), false).unwrap();
    for (i, scope) in [Access::Limited, Access::Full, access]
        .into_iter()
        .enumerate()
    {
        // Reuse only the synthetic index, never enumerate the host system for these policies.
        scan.access = scope.clone();
        scan.startup_scan =
            Some(json!({"completedAt":1000+i,"examined":i,"seconds":1,"allocated":0}));
        store.save(&scan).unwrap();
        assert_eq!(
            store.restore(scope.clone()).unwrap().saved_at,
            Some(1000 + i as u64)
        );
        assert_eq!(store.status(Some(&scope))["last"]["examined"], i);
        assert!(store
            .restore(Access::Custom(vec![f.0.join("other")]))
            .is_err());
        let temp = dir.join("writing.sqlite");
        fs::write(&temp, b"interrupted").unwrap();
        assert!(store.save(&scan).is_err());
        assert_eq!(
            store.restore(scope).unwrap().saved_at,
            Some(1000 + i as u64)
        );
        fs::remove_file(temp).unwrap();
    }
    let db = rusqlite::Connection::open(dir.join("last.sqlite")).unwrap();
    db.execute(
        "UPDATE snapshot SET info=replace(info,'\"version\":1','\"version\":9')",
        [],
    )
    .unwrap();
    drop(db);
    assert!(store.restore(scan.access.clone()).is_err());
    store.configure(None, true).unwrap();
    assert_eq!(store.status(Some(&scan.access)), json!({"enabled":true}));
    assert!(top.exists());
}
