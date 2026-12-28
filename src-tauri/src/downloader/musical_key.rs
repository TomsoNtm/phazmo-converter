//! Reading and writing the musical key: `Am`, `A minor`, `8A`, `8A (Am)`, Open Key `1m`...

use crate::models::KeyTag;
use std::sync::atomic::{AtomicBool, Ordering};

const NAMES: [&str; 12] = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

/// How new key tags are written; follows the setting.
static CAMELOT_TAG: AtomicBool = AtomicBool::new(false);

pub fn set_tag_style(style: KeyTag) {
    CAMELOT_TAG.store(style == KeyTag::Camelot, Ordering::Relaxed);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MusicalKey {
    /// 0 = C ... 11 = B
    pub pitch: u8,
    pub minor: bool,
}

impl MusicalKey {
    pub fn parse(raw: &str) -> Option<Self> {
        let raw = raw.trim();
        let digits = raw.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 {
            let number: u8 = raw[..digits].parse().ok().filter(|n| (1..=12).contains(n))?;
            let mut rest = raw[digits..].trim_start().chars();
            let letter = rest.next()?;
            if rest.next().is_some_and(char::is_alphanumeric) {
                return None;
            }
            return match letter.to_ascii_uppercase() {
                'A' => Some(Self::from_wheel(number, true)),
                'B' => Some(Self::from_wheel(number, false)),
                // Open Key: 1m is Am, 1d is C
                'M' => Some(Self::from_wheel((number + 6) % 12 + 1, true)),
                'D' => Some(Self::from_wheel((number + 6) % 12 + 1, false)),
                _ => None,
            };
        }
        // "Am (8A)" and "Am / 8A": the name comes first
        let name = raw.split(['(', '/', '|']).next()?.trim();
        let mut chars = name.chars();
        let mut pitch: i8 = match chars.next()?.to_ascii_uppercase() {
            'C' => 0,
            'D' => 2,
            'E' => 4,
            'F' => 5,
            'G' => 7,
            'A' => 9,
            'B' => 11,
            _ => return None,
        };
        let mut rest = chars.as_str().trim_start();
        for (sign, step) in [("#", 1), ("♯", 1), ("sharp", 1), ("b", -1), ("♭", -1), ("flat", -1)] {
            if let Some(after) = rest.strip_prefix(sign) {
                pitch += step;
                rest = after;
                break;
            }
        }
        let rest = rest.trim_start_matches([' ', '-']);
        let minor = match rest {
            "" | "M" => false,
            "m" => true,
            _ => match rest.to_ascii_lowercase().as_str() {
                "maj" | "major" | "dur" => false,
                "min" | "minor" | "moll" => true,
                _ => return None,
            },
        };
        Some(Self { pitch: pitch.rem_euclid(12) as u8, minor })
    }

    /// Key at a place of the Camelot wheel: each step is a fifth up, 8A is Am and 8B is C.
    fn from_wheel(number: u8, minor: bool) -> Self {
        let root = if minor { 9 } else { 0 };
        Self { pitch: ((root + (number + 4) as u32 * 7) % 12) as u8, minor }
    }

    /// `Am`, at most three characters like the ID3 standard asks for.
    pub fn name(self) -> String {
        format!("{}{}", NAMES[self.pitch as usize % 12], if self.minor { "m" } else { "" })
    }

    /// `8A`
    pub fn camelot(self) -> String {
        let number = (1..=12).find(|n| Self::from_wheel(*n, self.minor) == self).unwrap_or(1);
        format!("{}{}", number, if self.minor { 'A' } else { 'B' })
    }

    /// `8A (Am)`, the form shown in the app.
    pub fn label(self) -> String {
        format!("{} ({})", self.camelot(), self.name())
    }

    /// Text for the key tag, in the style chosen in Settings.
    pub fn tag_text(self) -> String {
        if CAMELOT_TAG.load(Ordering::Relaxed) { self.camelot() } else { self.name() }
    }
}

/// Display form of whatever a file's key tag says. Unknown text is shown as it is.
pub fn label(raw: &str) -> String {
    MusicalKey::parse(raw).map_or_else(|| raw.trim().to_string(), MusicalKey::label)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_notations_of_other_programs() {
        for (raw, want) in [
            ("Am", "8A (Am)"), ("8A", "8A (Am)"), ("08A", "8A (Am)"), ("8A (Am)", "8A (Am)"), ("Am (8A)", "8A (Am)"),
            ("1m", "8A (Am)"), ("A minor", "8A (Am)"), ("Amin", "8A (Am)"), ("a-moll", "8A (Am)"),
            ("1d", "8B (C)"), ("C", "8B (C)"), ("C major", "8B (C)"), ("Cmaj", "8B (C)"),
            ("F#m", "11A (F#m)"), ("Gbm", "11A (F#m)"), ("4m", "11A (F#m)"), ("G♭m", "11A (F#m)"),
            ("Abm", "1A (Abm)"), ("G#m", "1A (Abm)"), ("6m", "1A (Abm)"), ("B", "1B (B)"), ("Cb", "1B (B)"),
            ("Bb", "6B (Bb)"), ("Bbm", "3A (Bbm)"), ("12b", "12B (E)"), ("Db", "3B (C#)"),
            ("o", "o"), ("13A", "13A"), ("All", "All"), ("Hello", "Hello"), ("8Alpha", "8Alpha"), ("", ""),
        ] {
            assert_eq!(label(raw), want, "{raw}");
        }
    }

    #[test]
    fn every_key_survives_each_notation() {
        for pitch in 0..12 {
            for minor in [false, true] {
                let key = MusicalKey { pitch, minor };
                assert!(key.name().len() <= 3);
                for text in [key.name(), key.camelot(), key.label()] {
                    assert_eq!(MusicalKey::parse(&text), Some(key), "{text}");
                }
            }
        }
    }
}
