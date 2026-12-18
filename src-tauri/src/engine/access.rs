use super::*;

#[derive(Clone, Debug)]
pub enum Access {
    Full,
    Limited,
    Custom(Vec<PathBuf>),
}

impl Access {
    pub fn parse(mode: Option<&str>, folders: Vec<PathBuf>) -> Result<Self, String> {
        match mode {
            Some("full") => Ok(Self::Full),
            Some("limited") => Ok(Self::Limited),
            Some("custom") => Self::saved(folders),
            _ => Err("Choose Scan Mac access in Settings.".into()),
        }
    }

    pub fn custom(paths: Vec<PathBuf>) -> Result<Self, String> {
        let saved = Self::saved(paths)?;
        for path in saved.roots().unwrap() {
            saved.check(&path)?;
            if within_package(&path) {
                return Err("Choose folders outside packages.".into());
            }
        }
        Ok(saved)
    }

    // Saved locations may have moved or lost sandbox access since the picker closed.
    // Validate syntax now and check availability independently during each scan.
    fn saved(mut paths: Vec<PathBuf>) -> Result<Self, String> {
        if paths.is_empty() {
            return Err("Choose at least one folder.".into());
        }
        paths.sort();
        paths.dedup();
        let mut roots: Vec<PathBuf> = Vec::new();
        for path in paths {
            if path == Path::new("/")
                || path.starts_with("/Volumes")
                || path.starts_with("/System/Volumes")
                || path.to_str().is_none()
                || !path.is_absolute()
                || path
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err("Choose available local folders on the startup disk, outside packages and aliases.".into());
            }
            if !roots.iter().any(|root| path.starts_with(root)) {
                roots.push(path);
            }
        }
        Ok(Self::Custom(roots))
    }

    pub fn roots(&self) -> Option<Vec<PathBuf>> {
        match self {
            Self::Full => None,
            Self::Limited => Some(
                [
                    "/Applications",
                    "/System/Applications",
                    "/System/Library",
                    "/usr",
                ]
                .into_iter()
                .map(PathBuf::from)
                .collect(),
            ),
            Self::Custom(paths) => Some(paths.clone()),
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            Self::Full => "Full Disk Access requested",
            Self::Limited => "Limited Access",
            Self::Custom(_) => "Custom Access",
        }
    }

    pub fn check(&self, path: &Path) -> Result<(), String> {
        if path == Path::new("/") || matches!(self, Self::Full) {
            return Ok(());
        }
        if !self
            .roots()
            .unwrap()
            .iter()
            .any(|root| path.starts_with(root))
            || path.canonicalize().as_deref().ok() != Some(path)
            || !path.is_dir()
        {
            return Err("Folder outside the scan scope or unavailable. Check Settings.".into());
        }
        Ok(())
    }
}
