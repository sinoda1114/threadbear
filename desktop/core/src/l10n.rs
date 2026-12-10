// The UI's own words in the user's language (fork-local: Japanese for
// sinoda's copy). Everywhere else in the app the English string is the key:
// `tr` looks it up in the language's dictionary (l10n_ja.json, embedded) and
// hands back the translation, or the English key itself when there's none,
// so a string nobody has translated yet simply stays English. Templates are
// filled by `fill`/`trf` rather than format!, so a translation can reorder
// its placeholders: `{0}`/`{1}` are positional, `{}` is the next in line.
//
// The language is a process-wide switch (an atomic): the app sets it once
// at launch from its prefs, tests never do, so every existing test keeps
// seeing English. `tr_in` is the pure form for testing translations without
// touching the switch.
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::OnceLock;

/// The language the app's own words are in. English is the default and the
/// fallback: with `En` on, nothing about the app changes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Lang {
    #[default]
    En,
    Ja,
}

/// `"en"` or `"ja"`, as the prefs file writes it.
pub fn parse_lang(words: &str) -> Option<Lang> {
    match words {
        "en" => Some(Lang::En),
        "ja" => Some(Lang::Ja),
        _ => None,
    }
}

pub fn lang_name(lang: Lang) -> &'static str {
    match lang {
        Lang::En => "en",
        Lang::Ja => "ja",
    }
}

static LANG: AtomicU8 = AtomicU8::new(0);

pub fn lang() -> Lang {
    if LANG.load(Ordering::Relaxed) == 1 {
        Lang::Ja
    } else {
        Lang::En
    }
}

pub fn set_lang(lang: Lang) {
    LANG.store(
        match lang {
            Lang::En => 0,
            Lang::Ja => 1,
        },
        Ordering::Relaxed,
    );
}

fn dictionary() -> &'static HashMap<String, String> {
    static DICT: OnceLock<HashMap<String, String>> = OnceLock::new();
    DICT.get_or_init(|| {
        let all: HashMap<String, String> =
            serde_json::from_str(include_str!("l10n_ja.json")).unwrap_or_default();
        // Keys starting with an underscore (the file's own notes) aren't translations.
        all.into_iter()
            .filter(|(key, _)| !key.starts_with('_'))
            .collect()
    })
}

/// `key`'s words in the current language, or `key` itself when there's no
/// translation (or none is wanted). Cheap in English: no lookup at all.
pub fn tr(key: &str) -> Cow<'_, str> {
    tr_in(lang(), key)
}

/// `tr` for the places that must hand back a `&'static str` (a label type
/// in the view layer). Sound because the dictionary itself is static: a
/// reference into it lives as long as the process. Templates can't use this:
/// filling them makes an owned string.
pub fn tr_static(key: &'static str) -> &'static str {
    if lang() == Lang::En {
        return key;
    }
    dictionary().get(key).map_or(key, |words| words.as_str())
}

/// `tr` for a language given by hand: the testable form, and what a caller
/// uses when the words go somewhere the switch shouldn't reach.
pub fn tr_in(lang: Lang, key: &str) -> Cow<'_, str> {
    match lang {
        Lang::En => Cow::Borrowed(key),
        Lang::Ja => match dictionary().get(key) {
            Some(words) => Cow::Owned(words.clone()),
            None => Cow::Borrowed(key),
        },
    }
}

/// Fill a template's placeholders. `{0}`/`{1}`/… pick an argument by place,
/// so a translation can reorder them; `{}` takes the next one in line, as
/// format! would. `{{` and `}}` are a literal brace. A placeholder with no
/// argument is left as it is, so a half-filled template reads as wrong
/// rather than crashing a UI thread. Bytes are safe to scan here: `{` and
/// `}` are ASCII and never appear inside a multibyte UTF-8 sequence.
pub fn fill(template: &str, args: &[String]) -> String {
    let bytes = template.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut next = 0usize;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' && bytes.get(i + 1) == Some(&b'{') {
            out.push(b'{');
            i += 2;
        } else if bytes[i] == b'}' && bytes.get(i + 1) == Some(&b'}') {
            out.push(b'}');
            i += 2;
        } else if bytes[i] == b'{' && bytes.get(i + 1) == Some(&b'}') {
            match args.get(next) {
                Some(arg) => out.extend_from_slice(arg.as_bytes()),
                None => out.extend_from_slice(b"{}"),
            }
            next += 1;
            i += 2;
        } else if bytes[i] == b'{' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit) {
            let mut j = i + 1;
            while bytes.get(j).is_some_and(u8::is_ascii_digit) {
                j += 1;
            }
            if bytes.get(j) == Some(&b'}') {
                match template[i + 1..j]
                    .parse::<usize>()
                    .ok()
                    .and_then(|at| args.get(at))
                {
                    Some(arg) => out.extend_from_slice(arg.as_bytes()),
                    None => out.extend_from_slice(&bytes[i..=j]),
                }
                i = j + 1;
            } else {
                out.push(bytes[i]);
                i += 1;
            }
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| template.to_owned())
}

/// `tr` then `fill`: the one call a format!-style site needs.
pub fn trf(key: &str, args: &[String]) -> String {
    fill(&tr(key), args)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn english_is_the_key_itself() {
        assert_eq!(tr_in(Lang::En, "Resets {0}"), "Resets {0}");
    }

    #[test]
    fn an_unknown_key_is_the_key_itself() {
        assert_eq!(
            tr_in(Lang::Ja, "a key nobody translated"),
            "a key nobody translated"
        );
    }

    #[test]
    fn fill_takes_indexed_and_bare_placeholders() {
        let args = &["a".to_string(), "b".to_string()];
        assert_eq!(fill("{0} and {1}", args), "a and b");
        assert_eq!(fill("{} and {}", args), "a and b");
        assert_eq!(fill("{1} and {0}", args), "b and a");
        assert_eq!(fill("no holes", args), "no holes");
        assert_eq!(fill("{{x}} {0}", args), "{x} a");
    }

    #[test]
    fn japanese_templates_fill_translated_placeholders() {
        let template = tr_in(Lang::Ja, "Runs out {0}, {1} before it resets");
        assert_eq!(
            fill(&template, &["午後6時".to_string(), "2時間".to_string()]),
            "午後6時に使い切ります（リセットの2時間前）"
        );
        assert_eq!(tr_in(Lang::Ja, "Tokens by hour"), "時間ごとのトークン");
    }

    #[test]
    fn fill_leaves_a_missing_argument_alone() {
        // Indexed holes don't move the bare holes' counter: {1} has no
        // argument and stays, and the bare one takes the first argument.
        assert_eq!(fill("{1} {}", &["a".to_string()]), "{1} a");
    }

    #[test]
    fn the_dictionary_is_valid_json_with_nonempty_values() {
        assert!(
            !dictionary().is_empty(),
            "l10n_ja.json loaded no translations"
        );
        for (key, words) in dictionary() {
            assert!(!key.is_empty());
            assert!(!words.is_empty(), "empty translation for {key}");
        }
    }

    #[test]
    fn templates_keep_their_placeholders_in_translation() {
        // A key with placeholders must translate to a template with the same
        // holes, or its arguments end up dropped or doubled.
        fn holes(s: &str) -> Vec<String> {
            let bytes = s.as_bytes();
            let mut out = Vec::new();
            let mut i = 0;
            while i + 1 < bytes.len() {
                if bytes[i] == b'{' && bytes[i + 1] == b'}' {
                    out.push("{}".to_string());
                    i += 2;
                } else if bytes[i] == b'{' && bytes[i + 1].is_ascii_digit() {
                    let mut j = i + 1;
                    while j < bytes.len() && bytes[j].is_ascii_digit() {
                        j += 1;
                    }
                    if j < bytes.len() && bytes[j] == b'}' {
                        out.push(s[i..=j].to_string());
                        i = j;
                    }
                }
                i += 1;
            }
            let mut sorted = out;
            sorted.sort();
            sorted
        }
        for (key, words) in dictionary() {
            assert_eq!(
                holes(key),
                holes(words),
                "placeholders differ for {key}: {words}"
            );
        }
    }
}
