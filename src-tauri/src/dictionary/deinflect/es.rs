// Spanish deinflection rules adapted from Yomitan.
// Copyright (C) 2024-2026 Yomitan Authors (ext/js/language/es/spanish-transforms.js,
// https://github.com/yomidevs/yomitan at commit d3c54c1).
// Copyright (C) 2026 Yuu-4chan (the Rust translation and changes below).
// SPDX-License-Identifier: GPL-3.0-or-later
//
// This file is free software: you can redistribute it and/or modify it under the terms of the
// GNU General Public License as published by the Free Software Foundation, either version 3 of
// the License, or (at your option) any later version. It is distributed WITHOUT ANY WARRANTY;
// see the LICENSE file at the repository root.

//! The Spanish deinflection rules: Yomitan's Spanish transforms (the simple tenses with their
//! stem changes, participles, reflexive verbs, noun plurals and feminine adjectives), translated
//! to Rust, followed by Komori's own rules for what they leave out: pronouns joined to an
//! infinitive or gerund, adjective plurals, diminutives, superlatives and adverbs in -mente.
//! Yomitan's pronominal rule (me despertar → despertarse) spans two words and is left out.

use std::sync::LazyLock;

use super::{
    deinflect_bounded, named_classes, rule, stem_change, whole_word, Candidate, Rule, RuleSet,
    MAX_CANDIDATES, MAX_STEPS,
};

/// -ar verbs (`v_ar`).
pub(crate) const V_AR: u32 = 1;
/// -er verbs (`v_er`).
pub(crate) const V_ER: u32 = 1 << 1;
/// -ir verbs (`v_ir`).
pub(crate) const V_IR: u32 = 1 << 2;
/// Verbs (`v`).
pub(crate) const V: u32 = V_AR | V_ER | V_IR;
/// Singular nouns (`ns`).
pub(crate) const NS: u32 = 1 << 3;
/// Plural nouns (`np`).
pub(crate) const NP: u32 = 1 << 4;
/// Nouns (`n`).
pub(crate) const N: u32 = NS | NP;
/// Adjectives (`adj`).
pub(crate) const ADJ: u32 = 1 << 5;
/// The word classes a term's rules can name.
pub(crate) const DICTIONARY_FORMS: u32 = V | N | ADJ;

/// The word classes a term's space-separated rules name.
pub(crate) fn word_classes(rules: &str) -> u32 {
    named_classes(rules, &[("v", V), ("n", N), ("adj", ADJ)])
}

const PLURAL: &str = "plural";
const FEMININE_ADJECTIVE: &str = "feminine adjective";
const PRESENT_INDICATIVE: &str = "present indicative";
const PRETERITE: &str = "preterite";
const IMPERFECT: &str = "imperfect";
const PROGRESSIVE: &str = "progressive";
const IMPERATIVE: &str = "imperative";
const CONDITIONAL: &str = "conditional";
const FUTURE: &str = "future";
const PRESENT_SUBJUNCTIVE: &str = "present subjunctive";
const IMPERFECT_SUBJUNCTIVE: &str = "imperfect subjunctive";
const PARTICIPLE: &str = "participle";
const REFLEXIVE: &str = "reflexive";
const PRONOUN_SUBSTITUTION: &str = "pronoun substitution";
const PRONOUN: &str = "pronoun";
const DIMINUTIVE: &str = "diminutive";
const SUPERLATIVE: &str = "superlative";
const ADVERB: &str = "adverb";

/// Yomitan's rules, in its transform order.
#[rustfmt::skip]
const YOMITAN: &[Rule] = &[
    rule(PLURAL, "s", "", NP, NS),
    rule(PLURAL, "es", "", NP, NS),
    rule(PLURAL, "ces", "z", NP, NS),
    rule(PLURAL, "ases", "ás", NP, NS),
    rule(PLURAL, "eses", "és", NP, NS),
    rule(PLURAL, "ises", "ís", NP, NS),
    rule(PLURAL, "oses", "ós", NP, NS),
    rule(PLURAL, "uses", "ús", NP, NS),
    rule(PLURAL, "anes", "án", NP, NS),
    rule(PLURAL, "enes", "én", NP, NS),
    rule(PLURAL, "ines", "ín", NP, NS),
    rule(PLURAL, "ones", "ón", NP, NS),
    rule(PLURAL, "unes", "ún", NP, NS),
    rule(FEMININE_ADJECTIVE, "a", "o", ADJ, ADJ),
    rule(FEMININE_ADJECTIVE, "a", "", ADJ, ADJ),
    rule(FEMININE_ADJECTIVE, "ana", "án", ADJ, ADJ),
    rule(FEMININE_ADJECTIVE, "ena", "én", ADJ, ADJ),
    rule(FEMININE_ADJECTIVE, "ina", "ín", ADJ, ADJ),
    rule(FEMININE_ADJECTIVE, "ona", "ón", ADJ, ADJ),
    rule(FEMININE_ADJECTIVE, "asa", "ás", ADJ, ADJ),
    rule(FEMININE_ADJECTIVE, "esa", "és", ADJ, ADJ),
    rule(FEMININE_ADJECTIVE, "isa", "ís", ADJ, ADJ),
    rule(FEMININE_ADJECTIVE, "osa", "ós", ADJ, ADJ),
    stem_change(PRESENT_INDICATIVE, "ie", "e", &["o", "as", "a", "an"], "ar", V_AR, V_AR),
    stem_change(PRESENT_INDICATIVE, "ie", "e", &["o", "es", "e", "en"], "er", V_ER, V_ER),
    stem_change(PRESENT_INDICATIVE, "ie", "e", &["o", "es", "e", "en"], "ir", V_IR, V_IR),
    stem_change(PRESENT_INDICATIVE, "ue", "u", &["o", "as", "a", "an"], "ar", V_AR, V_AR).only_starting("jue", &["o", "as", "a", "an"]),
    stem_change(PRESENT_INDICATIVE, "ue", "o", &["o", "as", "a", "an"], "ar", V_AR, V_AR).not_starting("jue"),
    stem_change(PRESENT_INDICATIVE, "hue", "o", &["o", "es", "e", "en"], "er", V_ER, V_ER).only_starting("hue", &["o", "es", "e", "en"]),
    stem_change(PRESENT_INDICATIVE, "ue", "o", &["o", "es", "e", "en"], "er", V_ER, V_ER).not_starting("hue"),
    stem_change(PRESENT_INDICATIVE, "ue", "o", &["o", "es", "e", "en"], "ir", V_IR, V_IR),
    stem_change(PRESENT_INDICATIVE, "i", "e", &["o", "es", "e", "en"], "ir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "o", "ar", V_AR, V_AR),
    rule(PRESENT_INDICATIVE, "as", "ar", V_AR, V_AR),
    rule(PRESENT_INDICATIVE, "a", "ar", V_AR, V_AR),
    rule(PRESENT_INDICATIVE, "amos", "ar", V_AR, V_AR),
    rule(PRESENT_INDICATIVE, "áis", "ar", V_AR, V_AR),
    rule(PRESENT_INDICATIVE, "an", "ar", V_AR, V_AR),
    rule(PRESENT_INDICATIVE, "o", "er", V_ER, V_ER),
    rule(PRESENT_INDICATIVE, "es", "er", V_ER, V_ER),
    rule(PRESENT_INDICATIVE, "e", "er", V_ER, V_ER),
    rule(PRESENT_INDICATIVE, "emos", "er", V_ER, V_ER),
    rule(PRESENT_INDICATIVE, "éis", "er", V_ER, V_ER),
    rule(PRESENT_INDICATIVE, "en", "er", V_ER, V_ER),
    rule(PRESENT_INDICATIVE, "o", "ir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "es", "ir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "e", "ir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "imos", "ir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "ís", "ir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "en", "ir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "uyo", "uir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "uyes", "uir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "uye", "uir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "uyen", "uir", V_IR, V_IR),
    rule(PRESENT_INDICATIVE, "tengo", "tener", V, V),
    rule(PRESENT_INDICATIVE, "tienes", "tener", V, V),
    rule(PRESENT_INDICATIVE, "tiene", "tener", V, V),
    rule(PRESENT_INDICATIVE, "tenemos", "tener", V, V),
    rule(PRESENT_INDICATIVE, "tenéis", "tener", V, V),
    rule(PRESENT_INDICATIVE, "tienen", "tener", V, V),
    rule(PRESENT_INDICATIVE, "oigo", "oír", V, V),
    rule(PRESENT_INDICATIVE, "oyes", "oír", V, V),
    rule(PRESENT_INDICATIVE, "oye", "oír", V, V),
    rule(PRESENT_INDICATIVE, "oímos", "oír", V, V),
    rule(PRESENT_INDICATIVE, "oís", "oír", V, V),
    rule(PRESENT_INDICATIVE, "oyen", "oír", V, V),
    rule(PRESENT_INDICATIVE, "vengo", "venir", V, V),
    rule(PRESENT_INDICATIVE, "vienes", "venir", V, V),
    rule(PRESENT_INDICATIVE, "viene", "venir", V, V),
    rule(PRESENT_INDICATIVE, "venimos", "venir", V, V),
    rule(PRESENT_INDICATIVE, "venís", "venir", V, V),
    rule(PRESENT_INDICATIVE, "vienen", "venir", V, V),
    rule(PRESENT_INDICATIVE, "go", "guir", V, V),
    rule(PRESENT_INDICATIVE, "jo", "ger", V, V),
    rule(PRESENT_INDICATIVE, "jo", "gir", V, V),
    rule(PRESENT_INDICATIVE, "aigo", "aer", V, V),
    rule(PRESENT_INDICATIVE, "zco", "cer", V, V),
    rule(PRESENT_INDICATIVE, "zco", "cir", V, V),
    rule(PRESENT_INDICATIVE, "hago", "hacer", V, V),
    rule(PRESENT_INDICATIVE, "pongo", "poner", V, V),
    rule(PRESENT_INDICATIVE, "lgo", "lir", V, V),
    rule(PRESENT_INDICATIVE, "lgo", "ler", V, V),
    whole_word(PRESENT_INDICATIVE, "quepo", "caber", V, V),
    whole_word(PRESENT_INDICATIVE, "doy", "dar", V, V),
    whole_word(PRESENT_INDICATIVE, "sé", "saber", V, V),
    whole_word(PRESENT_INDICATIVE, "veo", "ver", V, V),
    whole_word(PRESENT_INDICATIVE, "soy", "ser", V, V),
    whole_word(PRESENT_INDICATIVE, "eres", "ser", V, V),
    whole_word(PRESENT_INDICATIVE, "es", "ser", V, V),
    whole_word(PRESENT_INDICATIVE, "somos", "ser", V, V),
    whole_word(PRESENT_INDICATIVE, "sois", "ser", V, V),
    whole_word(PRESENT_INDICATIVE, "son", "ser", V, V),
    whole_word(PRESENT_INDICATIVE, "estoy", "estar", V, V),
    whole_word(PRESENT_INDICATIVE, "estás", "estar", V, V),
    whole_word(PRESENT_INDICATIVE, "está", "estar", V, V),
    whole_word(PRESENT_INDICATIVE, "estamos", "estar", V, V),
    whole_word(PRESENT_INDICATIVE, "estáis", "estar", V, V),
    whole_word(PRESENT_INDICATIVE, "están", "estar", V, V),
    whole_word(PRESENT_INDICATIVE, "voy", "ir", V, V),
    whole_word(PRESENT_INDICATIVE, "vas", "ir", V, V),
    whole_word(PRESENT_INDICATIVE, "va", "ir", V, V),
    whole_word(PRESENT_INDICATIVE, "vamos", "ir", V, V),
    whole_word(PRESENT_INDICATIVE, "vais", "ir", V, V),
    whole_word(PRESENT_INDICATIVE, "van", "ir", V, V),
    whole_word(PRESENT_INDICATIVE, "he", "haber", V, V),
    whole_word(PRESENT_INDICATIVE, "has", "haber", V, V),
    whole_word(PRESENT_INDICATIVE, "ha", "haber", V, V),
    whole_word(PRESENT_INDICATIVE, "hemos", "haber", V, V),
    whole_word(PRESENT_INDICATIVE, "habéis", "haber", V, V),
    whole_word(PRESENT_INDICATIVE, "han", "haber", V, V),
    stem_change(PRETERITE, "i", "e", &["ió", "ieron"], "ir", V_IR, V_IR),
    stem_change(PRETERITE, "u", "o", &["ió", "ieron"], "ir", V_IR, V_IR),
    rule(PRETERITE, "é", "ar", V_AR, V_AR),
    rule(PRETERITE, "aste", "ar", V_AR, V_AR),
    rule(PRETERITE, "ó", "ar", V_AR, V_AR),
    rule(PRETERITE, "amos", "ar", V_AR, V_AR),
    rule(PRETERITE, "asteis", "ar", V_AR, V_AR),
    rule(PRETERITE, "aron", "ar", V_AR, V_AR),
    rule(PRETERITE, "í", "er", V_ER, V_ER),
    rule(PRETERITE, "iste", "er", V_ER, V_ER),
    rule(PRETERITE, "ió", "er", V_ER, V_ER),
    rule(PRETERITE, "imos", "er", V_ER, V_ER),
    rule(PRETERITE, "isteis", "er", V_ER, V_ER),
    rule(PRETERITE, "ieron", "er", V_ER, V_ER),
    rule(PRETERITE, "í", "ir", V_IR, V_IR),
    rule(PRETERITE, "iste", "ir", V_IR, V_IR),
    rule(PRETERITE, "ió", "ir", V_IR, V_IR),
    rule(PRETERITE, "imos", "ir", V_IR, V_IR),
    rule(PRETERITE, "isteis", "ir", V_IR, V_IR),
    rule(PRETERITE, "ieron", "ir", V_IR, V_IR),
    rule(PRETERITE, "qué", "car", V, V),
    rule(PRETERITE, "gué", "gar", V, V),
    rule(PRETERITE, "cé", "zar", V, V),
    rule(PRETERITE, "í", "uir", V, V),
    whole_word(PRETERITE, "fui", "ser", V, V),
    whole_word(PRETERITE, "fuiste", "ser", V, V),
    whole_word(PRETERITE, "fue", "ser", V, V),
    whole_word(PRETERITE, "fuimos", "ser", V, V),
    whole_word(PRETERITE, "fuisteis", "ser", V, V),
    whole_word(PRETERITE, "fueron", "ser", V, V),
    whole_word(PRETERITE, "fui", "ir", V, V),
    whole_word(PRETERITE, "fuiste", "ir", V, V),
    whole_word(PRETERITE, "fue", "ir", V, V),
    whole_word(PRETERITE, "fuimos", "ir", V, V),
    whole_word(PRETERITE, "fuisteis", "ir", V, V),
    whole_word(PRETERITE, "fueron", "ir", V, V),
    whole_word(PRETERITE, "di", "dar", V, V),
    whole_word(PRETERITE, "diste", "dar", V, V),
    whole_word(PRETERITE, "dio", "dar", V, V),
    whole_word(PRETERITE, "dimos", "dar", V, V),
    whole_word(PRETERITE, "disteis", "dar", V, V),
    whole_word(PRETERITE, "dieron", "dar", V, V),
    rule(PRETERITE, "hice", "hacer", V, V),
    rule(PRETERITE, "hiciste", "hacer", V, V),
    rule(PRETERITE, "hizo", "hacer", V, V),
    rule(PRETERITE, "hicimos", "hacer", V, V),
    rule(PRETERITE, "hicisteis", "hacer", V, V),
    rule(PRETERITE, "hicieron", "hacer", V, V),
    rule(PRETERITE, "puse", "poner", V, V),
    rule(PRETERITE, "pusiste", "poner", V, V),
    rule(PRETERITE, "puso", "poner", V, V),
    rule(PRETERITE, "pusimos", "poner", V, V),
    rule(PRETERITE, "pusisteis", "poner", V, V),
    rule(PRETERITE, "pusieron", "poner", V, V),
    rule(PRETERITE, "dije", "decir", V, V),
    rule(PRETERITE, "dijiste", "decir", V, V),
    rule(PRETERITE, "dijo", "decir", V, V),
    rule(PRETERITE, "dijimos", "decir", V, V),
    rule(PRETERITE, "dijisteis", "decir", V, V),
    rule(PRETERITE, "dijeron", "decir", V, V),
    rule(PRETERITE, "vine", "venir", V, V),
    rule(PRETERITE, "viniste", "venir", V, V),
    rule(PRETERITE, "vino", "venir", V, V),
    rule(PRETERITE, "vinimos", "venir", V, V),
    rule(PRETERITE, "vinisteis", "venir", V, V),
    rule(PRETERITE, "vinieron", "venir", V, V),
    whole_word(PRETERITE, "quise", "querer", V, V),
    whole_word(PRETERITE, "quisiste", "querer", V, V),
    whole_word(PRETERITE, "quiso", "querer", V, V),
    whole_word(PRETERITE, "quisimos", "querer", V, V),
    whole_word(PRETERITE, "quisisteis", "querer", V, V),
    whole_word(PRETERITE, "quisieron", "querer", V, V),
    rule(PRETERITE, "tuve", "tener", V, V),
    rule(PRETERITE, "tuviste", "tener", V, V),
    rule(PRETERITE, "tuvo", "tener", V, V),
    rule(PRETERITE, "tuvimos", "tener", V, V),
    rule(PRETERITE, "tuvisteis", "tener", V, V),
    rule(PRETERITE, "tuvieron", "tener", V, V),
    whole_word(PRETERITE, "pude", "poder", V, V),
    whole_word(PRETERITE, "pudiste", "poder", V, V),
    whole_word(PRETERITE, "pudo", "poder", V, V),
    whole_word(PRETERITE, "pudimos", "poder", V, V),
    whole_word(PRETERITE, "pudisteis", "poder", V, V),
    whole_word(PRETERITE, "pudieron", "poder", V, V),
    whole_word(PRETERITE, "supe", "saber", V, V),
    whole_word(PRETERITE, "supiste", "saber", V, V),
    whole_word(PRETERITE, "supo", "saber", V, V),
    whole_word(PRETERITE, "supimos", "saber", V, V),
    whole_word(PRETERITE, "supisteis", "saber", V, V),
    whole_word(PRETERITE, "supieron", "saber", V, V),
    whole_word(PRETERITE, "estuve", "estar", V, V),
    whole_word(PRETERITE, "estuviste", "estar", V, V),
    whole_word(PRETERITE, "estuvo", "estar", V, V),
    whole_word(PRETERITE, "estuvimos", "estar", V, V),
    whole_word(PRETERITE, "estuvisteis", "estar", V, V),
    whole_word(PRETERITE, "estuvieron", "estar", V, V),
    whole_word(PRETERITE, "anduve", "andar", V, V),
    whole_word(PRETERITE, "anduviste", "andar", V, V),
    whole_word(PRETERITE, "anduvo", "andar", V, V),
    whole_word(PRETERITE, "anduvimos", "andar", V, V),
    whole_word(PRETERITE, "anduvisteis", "andar", V, V),
    whole_word(PRETERITE, "anduvieron", "andar", V, V),
    rule(IMPERFECT, "aba", "ar", V_AR, V_AR),
    rule(IMPERFECT, "abas", "ar", V_AR, V_AR),
    rule(IMPERFECT, "aba", "ar", V_AR, V_AR),
    rule(IMPERFECT, "ábamos", "ar", V_AR, V_AR),
    rule(IMPERFECT, "abais", "ar", V_AR, V_AR),
    rule(IMPERFECT, "aban", "ar", V_AR, V_AR),
    rule(IMPERFECT, "ía", "er", V_ER, V_ER),
    rule(IMPERFECT, "ías", "er", V_ER, V_ER),
    rule(IMPERFECT, "ía", "er", V_ER, V_ER),
    rule(IMPERFECT, "íamos", "er", V_ER, V_ER),
    rule(IMPERFECT, "íais", "er", V_ER, V_ER),
    rule(IMPERFECT, "ían", "er", V_ER, V_ER),
    rule(IMPERFECT, "ía", "ir", V_IR, V_IR),
    rule(IMPERFECT, "ías", "ir", V_IR, V_IR),
    rule(IMPERFECT, "ía", "ir", V_IR, V_IR),
    rule(IMPERFECT, "íamos", "ir", V_IR, V_IR),
    rule(IMPERFECT, "íais", "ir", V_IR, V_IR),
    rule(IMPERFECT, "ían", "ir", V_IR, V_IR),
    rule(IMPERFECT, "eía", "ir", V_IR, V_IR),
    rule(IMPERFECT, "eías", "ir", V_IR, V_IR),
    rule(IMPERFECT, "eía", "ir", V_IR, V_IR),
    rule(IMPERFECT, "eíamos", "ir", V_IR, V_IR),
    rule(IMPERFECT, "eíais", "ir", V_IR, V_IR),
    rule(IMPERFECT, "eían", "ir", V_IR, V_IR),
    whole_word(IMPERFECT, "era", "ser", V, V),
    whole_word(IMPERFECT, "eras", "ser", V, V),
    whole_word(IMPERFECT, "era", "ser", V, V),
    whole_word(IMPERFECT, "éramos", "ser", V, V),
    whole_word(IMPERFECT, "erais", "ser", V, V),
    whole_word(IMPERFECT, "eran", "ser", V, V),
    whole_word(IMPERFECT, "iba", "ir", V, V),
    whole_word(IMPERFECT, "ibas", "ir", V, V),
    whole_word(IMPERFECT, "iba", "ir", V, V),
    whole_word(IMPERFECT, "íbamos", "ir", V, V),
    whole_word(IMPERFECT, "ibais", "ir", V, V),
    whole_word(IMPERFECT, "iban", "ir", V, V),
    whole_word(IMPERFECT, "veía", "ver", V, V),
    whole_word(IMPERFECT, "veías", "ver", V, V),
    whole_word(IMPERFECT, "veía", "ver", V, V),
    whole_word(IMPERFECT, "veíamos", "ver", V, V),
    whole_word(IMPERFECT, "veíais", "ver", V, V),
    whole_word(IMPERFECT, "veían", "ver", V, V),
    stem_change(PROGRESSIVE, "i", "e", &["iendo"], "ir", V_IR, V_IR),
    stem_change(PROGRESSIVE, "u", "o", &["iendo"], "er", V_ER, V_ER),
    stem_change(PROGRESSIVE, "u", "o", &["iendo"], "ir", V_IR, V_IR),
    rule(PROGRESSIVE, "ando", "ar", V_AR, V_AR),
    rule(PROGRESSIVE, "iendo", "er", V_ER, V_ER),
    rule(PROGRESSIVE, "iendo", "ir", V_IR, V_IR),
    rule(PROGRESSIVE, "ayendo", "aer", V_ER, V_ER),
    rule(PROGRESSIVE, "eyendo", "eer", V_ER, V_ER),
    rule(PROGRESSIVE, "uyendo", "uir", V_IR, V_IR),
    whole_word(PROGRESSIVE, "oyendo", "oír", V, V),
    whole_word(PROGRESSIVE, "yendo", "ir", V, V),
    stem_change(IMPERATIVE, "ie", "e", &["a", "e", "en"], "ar", V_AR, V_AR),
    stem_change(IMPERATIVE, "ie", "e", &["e", "a", "an"], "er", V_ER, V_ER),
    stem_change(IMPERATIVE, "ie", "e", &["e", "a", "an"], "ir", V_IR, V_IR),
    stem_change(IMPERATIVE, "ue", "u", &["a", "e", "en"], "ar", V_AR, V_AR).only_starting("jue", &["a", "ue", "uen"]),
    stem_change(IMPERATIVE, "ue", "o", &["a", "e", "en"], "ar", V_AR, V_AR).not_starting("jue"),
    stem_change(IMPERATIVE, "hue", "o", &["e", "a", "an"], "er", V_ER, V_ER).only_starting("hue", &["e", "a", "an"]),
    stem_change(IMPERATIVE, "ue", "o", &["e", "a", "an"], "er", V_ER, V_ER).not_starting("hue"),
    stem_change(IMPERATIVE, "ue", "o", &["e", "a", "an"], "ir", V_IR, V_IR),
    stem_change(IMPERATIVE, "i", "e", &["e", "a", "an"], "ir", V_IR, V_IR),
    rule(IMPERATIVE, "a", "ar", V_AR, V_AR),
    rule(IMPERATIVE, "emos", "ar", V_AR, V_AR),
    rule(IMPERATIVE, "ad", "ar", V_AR, V_AR),
    rule(IMPERATIVE, "e", "er", V_ER, V_ER),
    rule(IMPERATIVE, "amos", "ar", V_ER, V_ER),
    rule(IMPERATIVE, "ed", "er", V_ER, V_ER),
    rule(IMPERATIVE, "e", "ir", V_IR, V_IR),
    rule(IMPERATIVE, "amos", "ar", V_IR, V_IR),
    rule(IMPERATIVE, "id", "ir", V_IR, V_IR),
    whole_word(IMPERATIVE, "diga", "decir", V, V),
    whole_word(IMPERATIVE, "sé", "ser", V, V),
    whole_word(IMPERATIVE, "ve", "ir", V, V),
    whole_word(IMPERATIVE, "ten", "tener", V, V),
    whole_word(IMPERATIVE, "ven", "venir", V, V),
    whole_word(IMPERATIVE, "haz", "hacer", V, V),
    whole_word(IMPERATIVE, "di", "decir", V, V),
    whole_word(IMPERATIVE, "pon", "poner", V, V),
    whole_word(IMPERATIVE, "sal", "salir", V, V),
    rule(IMPERATIVE, "es", "ar", V_AR, V_AR),
    rule(IMPERATIVE, "emos", "ar", V_AR, V_AR),
    rule(IMPERATIVE, "éis", "ar", V_AR, V_AR),
    rule(IMPERATIVE, "as", "er", V_ER, V_ER),
    rule(IMPERATIVE, "amos", "er", V_ER, V_ER),
    rule(IMPERATIVE, "áis", "er", V_ER, V_ER),
    rule(IMPERATIVE, "as", "ir", V_IR, V_IR),
    rule(IMPERATIVE, "amos", "ir", V_IR, V_IR),
    rule(IMPERATIVE, "áis", "ir", V_IR, V_IR),
    rule(CONDITIONAL, "ía", "", V, V),
    rule(CONDITIONAL, "ías", "", V, V),
    rule(CONDITIONAL, "ía", "", V, V),
    rule(CONDITIONAL, "íamos", "", V, V),
    rule(CONDITIONAL, "íais", "", V, V),
    rule(CONDITIONAL, "ían", "", V, V),
    whole_word(CONDITIONAL, "diría", "decir", V, V),
    whole_word(CONDITIONAL, "dirías", "decir", V, V),
    whole_word(CONDITIONAL, "diría", "decir", V, V),
    whole_word(CONDITIONAL, "diríamos", "decir", V, V),
    whole_word(CONDITIONAL, "diríais", "decir", V, V),
    whole_word(CONDITIONAL, "dirían", "decir", V, V),
    whole_word(CONDITIONAL, "haría", "hacer", V, V),
    whole_word(CONDITIONAL, "harías", "hacer", V, V),
    whole_word(CONDITIONAL, "haría", "hacer", V, V),
    whole_word(CONDITIONAL, "haríamos", "hacer", V, V),
    whole_word(CONDITIONAL, "haríais", "hacer", V, V),
    whole_word(CONDITIONAL, "harían", "hacer", V, V),
    whole_word(CONDITIONAL, "pondría", "poner", V, V),
    whole_word(CONDITIONAL, "pondrías", "poner", V, V),
    whole_word(CONDITIONAL, "pondría", "poner", V, V),
    whole_word(CONDITIONAL, "pondríamos", "poner", V, V),
    whole_word(CONDITIONAL, "pondríais", "poner", V, V),
    whole_word(CONDITIONAL, "pondrían", "poner", V, V),
    whole_word(CONDITIONAL, "saldría", "salir", V, V),
    whole_word(CONDITIONAL, "saldrías", "salir", V, V),
    whole_word(CONDITIONAL, "saldría", "salir", V, V),
    whole_word(CONDITIONAL, "saldríamos", "salir", V, V),
    whole_word(CONDITIONAL, "saldríais", "salir", V, V),
    whole_word(CONDITIONAL, "saldrían", "salir", V, V),
    whole_word(CONDITIONAL, "tendría", "tener", V, V),
    whole_word(CONDITIONAL, "tendrías", "tener", V, V),
    whole_word(CONDITIONAL, "tendría", "tener", V, V),
    whole_word(CONDITIONAL, "tendríamos", "tener", V, V),
    whole_word(CONDITIONAL, "tendríais", "tener", V, V),
    whole_word(CONDITIONAL, "tendrían", "tener", V, V),
    whole_word(CONDITIONAL, "vendría", "venir", V, V),
    whole_word(CONDITIONAL, "vendrías", "venir", V, V),
    whole_word(CONDITIONAL, "vendría", "venir", V, V),
    whole_word(CONDITIONAL, "vendríamos", "venir", V, V),
    whole_word(CONDITIONAL, "vendríais", "venir", V, V),
    whole_word(CONDITIONAL, "vendrían", "venir", V, V),
    whole_word(CONDITIONAL, "querría", "querer", V, V),
    whole_word(CONDITIONAL, "querrías", "querer", V, V),
    whole_word(CONDITIONAL, "querría", "querer", V, V),
    whole_word(CONDITIONAL, "querríamos", "querer", V, V),
    whole_word(CONDITIONAL, "querríais", "querer", V, V),
    whole_word(CONDITIONAL, "querrían", "querer", V, V),
    whole_word(CONDITIONAL, "podría", "poder", V, V),
    whole_word(CONDITIONAL, "podrías", "poder", V, V),
    whole_word(CONDITIONAL, "podría", "poder", V, V),
    whole_word(CONDITIONAL, "podríamos", "poder", V, V),
    whole_word(CONDITIONAL, "podríais", "poder", V, V),
    whole_word(CONDITIONAL, "podrían", "poder", V, V),
    whole_word(CONDITIONAL, "sabría", "saber", V, V),
    whole_word(CONDITIONAL, "sabrías", "saber", V, V),
    whole_word(CONDITIONAL, "sabría", "saber", V, V),
    whole_word(CONDITIONAL, "sabríamos", "saber", V, V),
    whole_word(CONDITIONAL, "sabríais", "saber", V, V),
    whole_word(CONDITIONAL, "sabrían", "saber", V, V),
    rule(FUTURE, "é", "", V, V),
    rule(FUTURE, "ás", "", V, V),
    rule(FUTURE, "á", "", V, V),
    rule(FUTURE, "emos", "", V, V),
    rule(FUTURE, "éis", "", V, V),
    rule(FUTURE, "án", "", V, V),
    rule(FUTURE, "diré", "decir", V, V),
    rule(FUTURE, "dirás", "decir", V, V),
    rule(FUTURE, "dirá", "decir", V, V),
    rule(FUTURE, "diremos", "decir", V, V),
    rule(FUTURE, "diréis", "decir", V, V),
    rule(FUTURE, "dirán", "decir", V, V),
    whole_word(FUTURE, "haré", "hacer", V, V),
    whole_word(FUTURE, "harás", "hacer", V, V),
    whole_word(FUTURE, "hará", "hacer", V, V),
    whole_word(FUTURE, "haremos", "hacer", V, V),
    whole_word(FUTURE, "haréis", "hacer", V, V),
    whole_word(FUTURE, "harán", "hacer", V, V),
    rule(FUTURE, "pondré", "poner", V, V),
    rule(FUTURE, "pondrás", "poner", V, V),
    rule(FUTURE, "pondrá", "poner", V, V),
    rule(FUTURE, "pondremos", "poner", V, V),
    rule(FUTURE, "pondréis", "poner", V, V),
    rule(FUTURE, "pondrán", "poner", V, V),
    whole_word(FUTURE, "saldré", "salir", V, V),
    whole_word(FUTURE, "saldrás", "salir", V, V),
    whole_word(FUTURE, "saldrá", "salir", V, V),
    whole_word(FUTURE, "saldremos", "salir", V, V),
    whole_word(FUTURE, "saldréis", "salir", V, V),
    whole_word(FUTURE, "saldrán", "salir", V, V),
    rule(FUTURE, "tendré", "tener", V, V),
    rule(FUTURE, "tendrás", "tener", V, V),
    rule(FUTURE, "tendrá", "tener", V, V),
    rule(FUTURE, "tendremos", "tener", V, V),
    rule(FUTURE, "tendréis", "tener", V, V),
    rule(FUTURE, "tendrán", "tener", V, V),
    rule(FUTURE, "vendré", "venir", V, V),
    rule(FUTURE, "vendrás", "venir", V, V),
    rule(FUTURE, "vendrá", "venir", V, V),
    rule(FUTURE, "vendremos", "venir", V, V),
    rule(FUTURE, "vendréis", "venir", V, V),
    rule(FUTURE, "vendrán", "venir", V, V),
    stem_change(PRESENT_SUBJUNCTIVE, "ie", "e", &["e", "es", "en"], "ar", V_AR, V_AR),
    stem_change(PRESENT_SUBJUNCTIVE, "ie", "e", &["a", "as", "an"], "er", V_ER, V_ER),
    stem_change(PRESENT_SUBJUNCTIVE, "ie", "e", &["a", "as", "an"], "ir", V_IR, V_IR),
    stem_change(PRESENT_SUBJUNCTIVE, "ue", "u", &["e", "es", "en"], "ar", V_AR, V_AR).only_starting("jue", &["ue", "ues", "uen"]),
    stem_change(PRESENT_SUBJUNCTIVE, "ue", "o", &["e", "es", "en"], "ar", V_AR, V_AR).not_starting("jue"),
    stem_change(PRESENT_SUBJUNCTIVE, "hue", "o", &["a", "as", "an"], "er", V_ER, V_ER).only_starting("hue", &["a", "as", "an"]),
    stem_change(PRESENT_SUBJUNCTIVE, "ue", "o", &["a", "as", "an"], "er", V_ER, V_ER).not_starting("hue"),
    stem_change(PRESENT_SUBJUNCTIVE, "ue", "o", &["a", "as", "an"], "ir", V_IR, V_IR),
    stem_change(PRESENT_SUBJUNCTIVE, "i", "e", &["a", "as", "an"], "ir", V_IR, V_IR),
    rule(PRESENT_SUBJUNCTIVE, "e", "ar", V_AR, V_AR),
    rule(PRESENT_SUBJUNCTIVE, "es", "ar", V_AR, V_AR),
    rule(PRESENT_SUBJUNCTIVE, "e", "ar", V_AR, V_AR),
    rule(PRESENT_SUBJUNCTIVE, "emos", "ar", V_AR, V_AR),
    rule(PRESENT_SUBJUNCTIVE, "éis", "ar", V_AR, V_AR),
    rule(PRESENT_SUBJUNCTIVE, "en", "ar", V_AR, V_AR),
    rule(PRESENT_SUBJUNCTIVE, "a", "er", V_ER, V_ER),
    rule(PRESENT_SUBJUNCTIVE, "as", "er", V_ER, V_ER),
    rule(PRESENT_SUBJUNCTIVE, "a", "er", V_ER, V_ER),
    rule(PRESENT_SUBJUNCTIVE, "amos", "er", V_ER, V_ER),
    rule(PRESENT_SUBJUNCTIVE, "áis", "er", V_ER, V_ER),
    rule(PRESENT_SUBJUNCTIVE, "an", "er", V_ER, V_ER),
    rule(PRESENT_SUBJUNCTIVE, "a", "ir", V_IR, V_IR),
    rule(PRESENT_SUBJUNCTIVE, "as", "ir", V_IR, V_IR),
    rule(PRESENT_SUBJUNCTIVE, "a", "ir", V_IR, V_IR),
    rule(PRESENT_SUBJUNCTIVE, "amos", "ir", V_IR, V_IR),
    rule(PRESENT_SUBJUNCTIVE, "áis", "ir", V_IR, V_IR),
    rule(PRESENT_SUBJUNCTIVE, "an", "ir", V_IR, V_IR),
    whole_word(PRESENT_SUBJUNCTIVE, "dé", "dar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "des", "dar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "dé", "dar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "demos", "dar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "deis", "dar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "den", "dar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "esté", "estar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "estés", "estar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "esté", "estar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "estemos", "estar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "estéis", "estar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "estén", "estar", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "sea", "ser", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "seas", "ser", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "sea", "ser", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "seamos", "ser", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "seáis", "ser", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "sean", "ser", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "vaya", "ir", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "vayas", "ir", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "vaya", "ir", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "vayamos", "ir", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "vayáis", "ir", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "vayan", "ir", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "haya", "haber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "hayas", "haber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "haya", "haber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "hayamos", "haber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "hayáis", "haber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "hayan", "haber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "sepa", "saber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "sepas", "saber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "sepa", "saber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "sepamos", "saber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "sepáis", "saber", V, V),
    whole_word(PRESENT_SUBJUNCTIVE, "sepan", "saber", V, V),
    rule(IMPERFECT_SUBJUNCTIVE, "ara", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "ase", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "aras", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "ases", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "ara", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "ase", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "áramos", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "ásemos", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "arais", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "aseis", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "aran", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "asen", "ar", V_AR, V_AR),
    rule(IMPERFECT_SUBJUNCTIVE, "iera", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "iese", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "ieras", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "ieses", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "iera", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "iese", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "iéramos", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "iésemos", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "ierais", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "ieseis", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "ieran", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "iesen", "er", V_ER, V_ER),
    rule(IMPERFECT_SUBJUNCTIVE, "iera", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "iese", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "ieras", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "ieses", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "iera", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "iese", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "iéramos", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "iésemos", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "ierais", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "ieseis", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "ieran", "ir", V_IR, V_IR),
    rule(IMPERFECT_SUBJUNCTIVE, "iesen", "ir", V_IR, V_IR),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuera", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuese", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fueras", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fueses", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuera", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuese", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuéramos", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuésemos", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuerais", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fueseis", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fueran", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuesen", "ser", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuera", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuese", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fueras", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fueses", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuera", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuese", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuéramos", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuésemos", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuerais", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fueseis", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fueran", "ir", V, V),
    whole_word(IMPERFECT_SUBJUNCTIVE, "fuesen", "ir", V, V),
    rule(PARTICIPLE, "ado", "ar", ADJ, V_AR),
    rule(PARTICIPLE, "ido", "er", ADJ, V_ER),
    rule(PARTICIPLE, "ido", "ir", ADJ, V_IR),
    rule(PARTICIPLE, "oído", "oír", ADJ, V),
    whole_word(PARTICIPLE, "dicho", "decir", ADJ, V),
    whole_word(PARTICIPLE, "escrito", "escribir", ADJ, V),
    whole_word(PARTICIPLE, "hecho", "hacer", ADJ, V),
    whole_word(PARTICIPLE, "muerto", "morir", ADJ, V),
    whole_word(PARTICIPLE, "puesto", "poner", ADJ, V),
    whole_word(PARTICIPLE, "roto", "romper", ADJ, V),
    whole_word(PARTICIPLE, "visto", "ver", ADJ, V),
    whole_word(PARTICIPLE, "vuelto", "volver", ADJ, V),
    rule(REFLEXIVE, "arse", "ar", V_AR, V_AR),
    rule(REFLEXIVE, "erse", "er", V_ER, V_ER),
    rule(REFLEXIVE, "irse", "ir", V_IR, V_IR),
    rule(PRONOUN_SUBSTITUTION, "arme", "arse", V_AR, V_AR),
    rule(PRONOUN_SUBSTITUTION, "arte", "arse", V_AR, V_AR),
    rule(PRONOUN_SUBSTITUTION, "arnos", "arse", V_ER, V_ER),
    rule(PRONOUN_SUBSTITUTION, "erme", "erse", V_ER, V_ER),
    rule(PRONOUN_SUBSTITUTION, "erte", "erse", V_ER, V_ER),
    rule(PRONOUN_SUBSTITUTION, "ernos", "erse", V_ER, V_ER),
    rule(PRONOUN_SUBSTITUTION, "irme", "irse", V_IR, V_IR),
    rule(PRONOUN_SUBSTITUTION, "irte", "irse", V_IR, V_IR),
    rule(PRONOUN_SUBSTITUTION, "irnos", "irse", V_IR, V_IR),
];

/// Pronouns joined to the end of an infinitive or gerund (hacerlo, diciéndole).
const PRONOUNS: &[&str] = &[
    "me", "te", "se", "nos", "os", "lo", "la", "los", "las", "le", "les",
];

/// Two pronouns joined together (dárselo), which accent the verb's stem.
const PRONOUN_PAIRS: &[&str] = &[
    "melo", "mela", "melos", "melas", "telo", "tela", "telos", "telas", "selo", "sela", "selos",
    "selas", "noslo", "nosla", "noslos", "noslas", "oslo", "osla", "oslos", "oslas",
];

/// Komori's rules after Yomitan's.
static KOMORI: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    let mut rules = Vec::new();
    for (ending, accented, base) in [
        ("ar", "ár", V_AR),
        ("er", "ér", V_ER),
        ("ir", "ír", V_IR),
        ("ando", "ándo", V_AR),
        ("iendo", "iéndo", V_ER | V_IR),
    ] {
        rules.extend(super::endings(PRONOUN, ending, PRONOUNS, ending, 0, base));
        rules.extend(super::endings(
            PRONOUN,
            accented,
            PRONOUN_PAIRS,
            ending,
            0,
            base,
        ));
        if ending.ends_with("do") {
            rules.extend(super::endings(PRONOUN, accented, PRONOUNS, ending, 0, base));
        }
    }
    rules.extend([
        rule(PLURAL, "s", "", ADJ, ADJ),
        rule(PLURAL, "es", "", ADJ, ADJ),
        rule(DIMINUTIVE, "ito", "o", N | ADJ, N | ADJ),
        rule(DIMINUTIVE, "ita", "a", N | ADJ, N | ADJ),
        rule(DIMINUTIVE, "cito", "", N | ADJ, N | ADJ),
        rule(DIMINUTIVE, "cita", "", N | ADJ, N | ADJ),
        rule(SUPERLATIVE, "ísimo", "o", ADJ, ADJ),
        rule(SUPERLATIVE, "ísimo", "e", ADJ, ADJ),
        rule(SUPERLATIVE, "ísima", "a", ADJ, ADJ),
        rule(ADVERB, "mente", "", 0, ADJ),
    ]);
    // Irregular participles after a prefix (devuelto, propuesto, descubierto).
    for (participle, verb) in [
        ("vuelto", "volver"),
        ("puesto", "poner"),
        ("abierto", "abrir"),
        ("cubierto", "cubrir"),
        ("dicho", "decir"),
        ("hecho", "hacer"),
        ("escrito", "escribir"),
        ("visto", "ver"),
    ] {
        rules.push(rule(PARTICIPLE, participle, verb, ADJ, V));
    }
    rules
});

static RULES: LazyLock<RuleSet<'static>> = LazyLock::new(|| RuleSet::new(YOMITAN, &KOMORI));

/// The forms `text` may be an inflection of (see `deinflect_bounded`), then those of a verb form
/// with pronouns joined after it (see `with_pronouns`).
pub(crate) fn deinflect(text: &str) -> Vec<Candidate> {
    let mut candidates = deinflect_bounded(text, &RULES, MAX_STEPS, MAX_CANDIDATES);
    for candidate in with_pronouns(text) {
        if !candidates
            .iter()
            .any(|seen| seen.text == candidate.text && seen.classes == candidate.classes)
        {
            candidates.push(candidate);
        }
    }
    candidates
}

/// A verb form with one or two pronouns joined after it: an imperative (dime, cómelo,
/// levántate, dámelo) or, in older books, any finite form (colocósela, díjole, veíanse), which
/// the joined pronoun may have given a written accent. The verb before the pronouns, as written
/// and without that accent, gives its candidates, each followed by `pronoun`.
fn with_pronouns(text: &str) -> Vec<Candidate> {
    let mut found: Vec<Candidate> = Vec::new();
    for pronoun in PRONOUN_PAIRS.iter().chain(PRONOUNS) {
        let Some(verb) = text.strip_suffix(pronoun) else {
            continue;
        };
        if verb.chars().count() < 2
            || !verb.ends_with(['a', 'e', 'i', 'o', 'á', 'é', 'í', 'ó', 'd', 'n', 'z'])
        {
            continue;
        }
        let plain: String = verb
            .chars()
            .map(|letter| match letter {
                'á' => 'a',
                'é' => 'e',
                'í' => 'i',
                'ó' => 'o',
                'ú' => 'u',
                other => other,
            })
            .collect();
        let verbs = if plain == verb {
            vec![verb.to_owned()]
        } else {
            vec![verb.to_owned(), plain]
        };
        for verb in verbs {
            let forms = deinflect_bounded(&verb, &RULES, MAX_STEPS - 1, MAX_CANDIDATES)
                .into_iter()
                .filter(|form| !form.inflections.is_empty() && form.classes & V != 0);
            for mut form in forms {
                form.inflections.push(PRONOUN);
                if !found
                    .iter()
                    .any(|seen| seen.text == form.text && seen.classes == form.classes)
                {
                    found.push(form);
                }
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(cases: &[(&str, &str, &[&str])]) {
        for &(text, form, inflections) in cases {
            let candidates = deinflect(text);
            assert!(
                candidates
                    .iter()
                    .any(|candidate| candidate.text == form && candidate.inflections == inflections),
                "{text} → {form}: {:?}",
                candidates
                    .into_iter()
                    .map(|candidate| (candidate.text, candidate.inflections))
                    .collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn inflected_forms_reach_their_dictionary_forms() {
        check(&[
            ("hablo", "hablar", &[PRESENT_INDICATIVE]),
            ("comemos", "comer", &[PRESENT_INDICATIVE]),
            ("piensan", "pensar", &[PRESENT_INDICATIVE]),
            ("juegas", "jugar", &[PRESENT_INDICATIVE]),
            ("huele", "oler", &[PRESENT_INDICATIVE]),
            ("duermo", "dormir", &[PRESENT_INDICATIVE]),
            ("pido", "pedir", &[PRESENT_INDICATIVE]),
            ("hablé", "hablar", &[PRETERITE]),
            ("pidió", "pedir", &[PRETERITE]),
            ("hablaba", "hablar", &[IMPERFECT]),
            ("durmiendo", "dormir", &[PROGRESSIVE]),
            ("hablaré", "hablar", &[FUTURE]),
            ("comería", "comer", &[CONDITIONAL]),
            ("juegues", "jugar", &[PRESENT_SUBJUNCTIVE]),
            ("hablara", "hablar", &[IMPERFECT_SUBJUNCTIVE]),
            ("hablado", "hablar", &[PARTICIPLE]),
            ("hecho", "hacer", &[PARTICIPLE]),
            ("fui", "ir", &[PRETERITE]),
            ("levantarse", "levantar", &[REFLEXIVE]),
            ("canciones", "canción", &[PLURAL]),
            ("lápices", "lápiz", &[PLURAL]),
            ("francesa", "francés", &[FEMININE_ADJECTIVE]),
            ("hacerlo", "hacer", &[PRONOUN]),
            ("dárselo", "dar", &[PRONOUN]),
            ("diciéndole", "decir", &[PROGRESSIVE, PRONOUN]),
            ("rojas", "rojo", &[FEMININE_ADJECTIVE, PLURAL]),
            ("casita", "casa", &[DIMINUTIVE]),
            ("lindísimo", "lindo", &[SUPERLATIVE]),
            ("rápidamente", "rápido", &[FEMININE_ADJECTIVE, ADVERB]),
            ("impide", "impedir", &[PRESENT_INDICATIVE]),
            ("devuelto", "devolver", &[PARTICIPLE]),
            ("propuesto", "proponer", &[PARTICIPLE]),
            ("abierto", "abrir", &[PARTICIPLE]),
            ("descubierto", "descubrir", &[PARTICIPLE]),
        ]);
    }

    #[test]
    fn a_verb_with_pronouns_joined_after_it_reaches_its_dictionary_form() {
        // The tense is the table's first name for the spelling (the tú imperative is spelled as
        // the present); the pronoun comes last.
        for (text, form) in [
            // Imperatives.
            ("cómelo", "comer"),
            ("levántate", "levantar"),
            ("escúchame", "escuchar"),
            ("siéntese", "sentar"),
            // Older books' finite forms.
            ("colocósela", "colocar"),
            ("díjole", "decir"),
            ("componíase", "componer"),
            ("diríase", "decir"),
            ("veíanse", "ver"),
        ] {
            let candidates = deinflect(text);
            assert!(
                candidates.iter().any(|candidate| candidate.text == form
                    && candidate.inflections.last() == Some(&PRONOUN)),
                "{text} → {form}: {:?}",
                candidates
                    .into_iter()
                    .map(|candidate| (candidate.text, candidate.inflections))
                    .collect::<Vec<_>>()
            );
        }
        // A word ending like a pronoun after s is not read as a verb and a pronoun.
        assert!(!deinflect("este")
            .iter()
            .any(|candidate| candidate.text == "es"));
    }

    #[test]
    fn rules_name_word_classes_by_whole_name() {
        assert_eq!(word_classes("v"), V);
        assert_eq!(word_classes("n adj"), N | ADJ);
        assert_eq!(word_classes("vt"), 0);
    }
}
