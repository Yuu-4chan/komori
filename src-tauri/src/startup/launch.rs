//! Only Komori's current-user Run value and its StartupApproved value are touched. Each copy of
//! Komori (each app identifier) has its own value: the release app keeps `Komori`, any other is
//! `Komori (<identifier>)`, so a test or portable copy never reads or overwrites the installed
//! app's entry.

/// The release app's identifier, whose entry keeps the name it always had.
#[cfg(windows)]
const RELEASE: &str = "app.komori.reader";
#[cfg(windows)]
const RELEASE_NAME: &str = "Komori";

/// The Run value name of the copy of Komori with `identifier`.
#[cfg(windows)]
pub(crate) fn value_name(identifier: &str) -> String {
    if identifier == RELEASE {
        RELEASE_NAME.into()
    } else {
        format!("{RELEASE_NAME} ({identifier})")
    }
}

#[cfg(windows)]
mod windows {
    use std::ptr;
    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS},
        System::Registry::*,
    };

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    use super::RELEASE_NAME;
    use std::sync::OnceLock;

    /// This copy's Run value name, set once at startup from its identifier.
    static NAME: OnceLock<String> = OnceLock::new();
    fn name() -> &'static str {
        NAME.get().map_or(RELEASE_NAME, String::as_str)
    }

    #[derive(Clone, Debug, PartialEq)]
    struct Value {
        kind: u32,
        bytes: Vec<u8>,
    }
    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(Some(0)).collect()
    }
    fn error(code: u32) -> String {
        format!("Windows startup entry could not be changed or read ({code})")
    }

    /// The registry calls, so tests can check names and moves without touching the Run key.
    trait Registry {
        fn read(&self, key: &str, name: &str) -> Result<Option<Value>, String>;
        fn write(&self, key: &str, name: &str, value: Option<&Value>) -> Result<(), String>;
    }

    /// The current user's registry.
    struct Native;
    impl Registry for Native {
        fn read(&self, key: &str, name: &str) -> Result<Option<Value>, String> {
            read(key, name)
        }
        fn write(&self, key: &str, name: &str, value: Option<&Value>) -> Result<(), String> {
            write(key, name, value)
        }
    }

    fn read(key: &str, name: &str) -> Result<Option<Value>, String> {
        let key = wide(key);
        let name = wide(name);
        let mut kind = 0;
        let mut size = 0;
        let flags = RRF_RT_ANY | RRF_NOEXPAND;
        // Both buffers are bounded native registry values, never caller paths.
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                flags,
                &mut kind,
                ptr::null_mut(),
                &mut size,
            )
        };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS {
            return Err(error(status));
        }
        if size > 65_536 {
            return Err("Windows startup entry is too large".into());
        }
        let mut bytes = vec![0; size as usize];
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                flags,
                &mut kind,
                bytes.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if status != ERROR_SUCCESS {
            return Err(error(status));
        }
        bytes.truncate(size as usize);
        Ok(Some(Value { kind, bytes }))
    }

    fn write(key: &str, name: &str, value: Option<&Value>) -> Result<(), String> {
        let key = wide(key);
        let name = wide(name);
        let status = unsafe {
            match value {
                Some(value) => RegSetKeyValueW(
                    HKEY_CURRENT_USER,
                    key.as_ptr(),
                    name.as_ptr(),
                    value.kind,
                    value.bytes.as_ptr().cast(),
                    value.bytes.len() as u32,
                ),
                None => RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()),
            }
        };
        if status == ERROR_SUCCESS || (value.is_none() && status == ERROR_FILE_NOT_FOUND) {
            Ok(())
        } else {
            Err(error(status))
        }
    }

    fn is_enabled(run: Option<&Value>, approved: Option<&Value>) -> bool {
        run.is_some_and(|value| {
            (value.kind == REG_SZ || value.kind == REG_EXPAND_SZ) && value.bytes.len() > 2
        }) && !approved.is_some_and(|value| {
            value.kind == REG_BINARY
                && value
                    .bytes
                    .first()
                    .is_some_and(|state| matches!(state, 3 | 7))
        })
    }

    pub fn enabled() -> Result<bool, String> {
        Ok(is_enabled(
            read(RUN, name())?.as_ref(),
            read(APPROVED, name())?.as_ref(),
        ))
    }

    fn command() -> Result<String, String> {
        Ok(format!(
            "\"{}\"",
            std::env::current_exe()
                .map_err(|e| e.to_string())?
                .display()
        ))
    }

    /// Names this copy's entry after `identifier`. A copy other than the release app that
    /// registered itself under the release app's name, as every copy once did, has that entry
    /// moved to its own name, once; an entry that starts another executable is left as it is.
    pub fn use_identifier(identifier: &str) -> Result<(), String> {
        let name = NAME.get_or_init(|| super::value_name(identifier));
        move_entry(&Native, RUN, APPROVED, name, &command()?)
    }

    fn move_entry(
        registry: &impl Registry,
        run_key: &str,
        approved_key: &str,
        name: &str,
        command: &str,
    ) -> Result<(), String> {
        if name == RELEASE_NAME || registry.read(run_key, name)?.is_some() {
            return Ok(());
        }
        let Some(old) = registry.read(run_key, RELEASE_NAME)? else {
            return Ok(());
        };
        if !starts(&old, command) {
            return Ok(());
        }
        let approved = registry.read(approved_key, RELEASE_NAME)?;
        registry.write(run_key, name, Some(&old))?;
        registry.write(approved_key, name, approved.as_ref())?;
        registry.write(approved_key, RELEASE_NAME, None)?;
        registry.write(run_key, RELEASE_NAME, None)
    }

    /// Whether a Run value starts `command`, as Windows compares paths: without case.
    fn starts(value: &Value, command: &str) -> bool {
        if value.kind != REG_SZ && value.kind != REG_EXPAND_SZ {
            return false;
        }
        let units: Vec<u16> = value
            .bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_le_bytes(*pair))
            .take_while(|unit| *unit != 0)
            .collect();
        String::from_utf16(&units).is_ok_and(|text| text.eq_ignore_ascii_case(command))
    }

    pub fn with_update<T>(
        enabled: Option<bool>,
        operation: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        update_at(
            &Native,
            RUN,
            APPROVED,
            name(),
            &command()?,
            enabled,
            operation,
        )
    }

    fn update_at<T>(
        registry: &impl Registry,
        run_key: &str,
        approved_key: &str,
        name: &str,
        command: &str,
        enabled: Option<bool>,
        operation: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let Some(enabled) = enabled else {
            return operation();
        };
        let previous = registry.read(run_key, name)?;
        let approved = registry.read(approved_key, name)?;
        let value = enabled.then(|| Value {
            kind: REG_SZ,
            bytes: wide(command)
                .iter()
                .flat_map(|unit| unit.to_le_bytes())
                .collect(),
        });
        let result = registry
            .write(run_key, name, value.as_ref())
            .and_then(|_| registry.write(approved_key, name, None))
            .and_then(|_| operation());
        if result.is_err() {
            let run_result = registry.write(run_key, name, previous.as_ref());
            let approved_result = registry.write(approved_key, name, approved.as_ref());
            if run_result.is_err() || approved_result.is_err() {
                return Err("Startup change failed and Windows could not restore its previous entry. Check Windows Startup apps.".into());
            }
        }
        result
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        /// A registry in memory, keyed by (key, name).
        #[derive(Default)]
        struct Fake(std::cell::RefCell<std::collections::HashMap<(String, String), Value>>);
        impl Registry for Fake {
            fn read(&self, key: &str, name: &str) -> Result<Option<Value>, String> {
                Ok(self.0.borrow().get(&(key.into(), name.into())).cloned())
            }
            fn write(&self, key: &str, name: &str, value: Option<&Value>) -> Result<(), String> {
                let entry = (key.to_string(), name.to_string());
                match value {
                    Some(value) => self.0.borrow_mut().insert(entry, value.clone()),
                    None => self.0.borrow_mut().remove(&entry),
                };
                Ok(())
            }
        }
        fn text(value: &str) -> Value {
            Value {
                kind: REG_SZ,
                bytes: wide(value)
                    .iter()
                    .flat_map(|unit| unit.to_le_bytes())
                    .collect(),
            }
        }

        #[test]
        fn each_copy_of_komori_has_its_own_entry_and_moves_its_old_one_once() {
            assert_eq!(super::super::value_name("app.komori.reader"), "Komori");
            let test = super::super::value_name("app.komori.langtest");
            assert_eq!(test, "Komori (app.komori.langtest)");
            let installed = r#""C:\Program Files\Komori\komori.exe""#;
            let copy = r#""C:\Tests\Komori Test.exe""#;
            let disabled = Value {
                kind: REG_BINARY,
                bytes: vec![3, 0, 0, 0],
            };

            // The installed app's entry is never taken by another copy.
            let registry = Fake::default();
            registry
                .write("Run", "Komori", Some(&text(installed)))
                .unwrap();
            move_entry(&registry, "Run", "Approved", &test, copy).unwrap();
            assert_eq!(
                registry.read("Run", "Komori").unwrap(),
                Some(text(installed))
            );
            assert_eq!(registry.read("Run", &test).unwrap(), None);
            // Turning Start with Windows on for the copy writes its own entry only.
            update_at(
                &registry,
                "Run",
                "Approved",
                &test,
                copy,
                Some(true),
                || Ok(()),
            )
            .unwrap();
            assert_eq!(registry.read("Run", &test).unwrap(), Some(text(copy)));
            assert_eq!(
                registry.read("Run", "Komori").unwrap(),
                Some(text(installed))
            );

            // A copy's own old entry under the release name moves to its name, with its state.
            let registry = Fake::default();
            let old = text(&copy.to_uppercase());
            registry.write("Run", "Komori", Some(&old)).unwrap();
            registry
                .write("Approved", "Komori", Some(&disabled))
                .unwrap();
            move_entry(&registry, "Run", "Approved", &test, copy).unwrap();
            assert_eq!(registry.read("Run", &test).unwrap(), Some(old.clone()));
            assert_eq!(
                registry.read("Approved", &test).unwrap(),
                Some(disabled.clone())
            );
            assert_eq!(registry.read("Run", "Komori").unwrap(), None);
            assert_eq!(registry.read("Approved", "Komori").unwrap(), None);
            // Once: a release entry written later is left alone.
            registry.write("Run", "Komori", Some(&text(copy))).unwrap();
            move_entry(&registry, "Run", "Approved", &test, copy).unwrap();
            assert_eq!(registry.read("Run", "Komori").unwrap(), Some(text(copy)));

            // The release app keeps its entry where it is.
            let registry = Fake::default();
            registry
                .write("Run", "Komori", Some(&text(installed)))
                .unwrap();
            move_entry(&registry, "Run", "Approved", "Komori", installed).unwrap();
            assert_eq!(
                registry.read("Run", "Komori").unwrap(),
                Some(text(installed))
            );
        }

        #[test]
        fn native_entry_quotes_executable_reflects_disabled_state_and_rolls_back_exactly() {
            let key = format!(r"Software\KomoriTest-{}", uuid::Uuid::new_v4());
            let approved_key = format!(r"{key}\Approved");
            let command = r#""C:\Program Files\Komori\Komori.exe""#;
            let old = Value {
                kind: REG_EXPAND_SZ,
                bytes: wide(r#""%LOCALAPPDATA%\Old Komori.exe""#)
                    .iter()
                    .flat_map(|unit| unit.to_le_bytes())
                    .collect(),
            };
            let disabled = Value {
                kind: REG_BINARY,
                bytes: vec![3, 0, 0, 0, 11, 12, 13, 14, 0, 0, 0, 0],
            };
            write(&key, "entry", Some(&old)).unwrap();
            write(&approved_key, "entry", Some(&disabled)).unwrap();
            assert!(!is_enabled(Some(&old), Some(&disabled)));
            let failure: Result<(), String> = update_at(
                &Native,
                &key,
                &approved_key,
                "entry",
                command,
                Some(true),
                || Err("database failed".into()),
            );
            assert!(failure.is_err());
            assert_eq!(read(&key, "entry").unwrap(), Some(old));
            assert_eq!(read(&approved_key, "entry").unwrap(), Some(disabled));
            update_at(
                &Native,
                &key,
                &approved_key,
                "entry",
                command,
                Some(true),
                || Ok(()),
            )
            .unwrap();
            let value = read(&key, "entry").unwrap().unwrap();
            assert!(is_enabled(Some(&value), None));
            assert_eq!(
                value.bytes,
                wide(command)
                    .iter()
                    .flat_map(|unit| unit.to_le_bytes())
                    .collect::<Vec<_>>()
            );
            update_at(
                &Native,
                &key,
                &approved_key,
                "entry",
                command,
                Some(false),
                || Ok(()),
            )
            .unwrap();
            assert_eq!(read(&key, "entry").unwrap(), None);
            let key = wide(&key);
            unsafe {
                RegDeleteTreeW(HKEY_CURRENT_USER, key.as_ptr());
            }
        }
    }
}

#[cfg(windows)]
pub(super) use windows::{enabled, use_identifier, with_update};

#[cfg(all(not(windows), desktop))]
pub(super) fn use_identifier(_identifier: &str) -> Result<(), String> {
    Ok(())
}
#[cfg(not(windows))]
pub(super) fn enabled() -> Result<bool, String> {
    Ok(false)
}
#[cfg(not(windows))]
pub(super) fn with_update<T>(
    enabled: Option<bool>,
    operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    if enabled == Some(true) {
        Err("Launching with Windows needs Windows".into())
    } else {
        operation()
    }
}
