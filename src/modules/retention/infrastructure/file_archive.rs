use crate::modules::retention::{
    application::ArchiveSink,
    domain::{ArchiveCandidate, ArchiveReceipt},
};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::PathBuf};

pub struct FileArchive {
    directory: PathBuf,
}

impl FileArchive {
    pub fn new(directory: PathBuf) -> Self {
        Self { directory }
    }
}

#[async_trait::async_trait]
impl ArchiveSink for FileArchive {
    async fn persist(&self, candidate: &ArchiveCandidate) -> Result<ArchiveReceipt, &'static str> {
        let directory = self.directory.join(candidate.source.collection());
        let bytes = candidate.bytes.clone();
        let key = hex::encode(Sha256::digest(candidate.id.as_bytes()));
        let source = candidate.source.collection();
        tokio::task::spawn_blocking(move || -> Result<ArchiveReceipt, &'static str> {
            fs::create_dir_all(&directory).map_err(|_| "ARCHIVE_DIRECTORY_FAILED")?;
            let checksum = hex::encode(Sha256::digest(&bytes));
            let filename = format!("{key}-{checksum}.bson");
            let destination = directory.join(&filename);
            if !destination.exists() {
                let temporary = directory.join(format!("{}.pending", ulid::Ulid::generate()));
                let mut file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&temporary)
                    .map_err(|_| "ARCHIVE_WRITE_FAILED")?;
                file.write_all(&bytes)
                    .and_then(|_| file.sync_all())
                    .map_err(|_| "ARCHIVE_WRITE_FAILED")?;
                drop(file);
                if let Err(error) = fs::hard_link(&temporary, &destination) {
                    if error.kind() != std::io::ErrorKind::AlreadyExists {
                        return Err("ARCHIVE_COMMIT_FAILED");
                    }
                }
                fs::remove_file(&temporary).map_err(|_| "ARCHIVE_COMMIT_FAILED")?;
                #[cfg(unix)]
                fs::File::open(&directory)
                    .and_then(|file| file.sync_all())
                    .map_err(|_| "ARCHIVE_COMMIT_FAILED")?;
            }
            let saved = fs::read(&destination).map_err(|_| "ARCHIVE_VERIFY_FAILED")?;
            if saved != bytes {
                return Err("ARCHIVE_VERIFY_FAILED");
            }
            Ok(ArchiveReceipt {
                path: format!("{source}/{filename}"),
                sha256: checksum,
                bytes: bytes.len() as u64,
            })
        })
        .await
        .map_err(|_| "ARCHIVE_WRITE_FAILED")?
    }
}
