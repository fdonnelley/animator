//// The library of saved drawings. A drawing is a name and the source of its draw
//// function.

import examples
import gleam/dynamic/decode
import gleam/json
import gleam/list

// ── localStorage (data_ffi.mjs) ───────────────────────────────────────────────

/// The string stored in localStorage under key, or an Error if there isn't one.
@external(javascript, "./data_ffi.mjs", "storageGet")
pub fn storage_get(key: String) -> Result(String, Nil)

/// Store value in localStorage under key, replacing anything already there. If that
/// isn't possible, this logs the reason to the browser console.
@external(javascript, "./data_ffi.mjs", "storageSet")
pub fn storage_set(key: String, value: String) -> Nil

// ── The new-drawing prompt (data_ffi.mjs) ─────────────────────────────────────

/// Prompt the user to name a new drawing; "" (empty string) means they
/// cancelled or left it blank.
@external(javascript, "./data_ffi.mjs", "promptDrawingName")
pub fn prompt_drawing_name() -> String

// ── The saved library (one localStorage key) ─────────────────────────────────

const storage_key = "animator.library"

/// `open` is the drawing shown in the editor. `drawings` is every saved
/// program, in menu order, as the source text the user typed.
pub type Library {
  Library(open: String, drawings: List(#(String, String)))
}

/// The stored library, or the built-in examples with "fan" open when nothing
/// usable is stored. Does not write. A stored library is not merged back with
/// examples.all, so an edit of an example survives a reload.
pub fn load() -> Library {
  case storage_get(storage_key) {
    Error(_) -> examples_library()
    Ok(raw) ->
      case json.parse(raw, library_decoder()) {
        Ok(library) -> accept(library)
        Error(_) -> examples_library()
      }
  }
}

/// Replace the stored library with this one. The source strings are JSON
/// strings, so quotes, backslashes, newlines, and non-English letters survive.
pub fn save(library: Library) -> Nil {
  storage_set(storage_key, json.to_string(encode_library(library)))
}

/// The source stored under name, if that drawing is in the library.
pub fn source_of(library: Library, name: String) -> Result(String, Nil) {
  list.key_find(library.drawings, name)
}

fn examples_library() -> Library {
  Library(open: "fan", drawings: examples.all)
}

// An empty list, or an open name that is not in the list, is not a library.
fn accept(library: Library) -> Library {
  case library.drawings {
    [] -> examples_library()
    _ ->
      case source_of(library, library.open) {
        Ok(_) -> library
        Error(_) -> examples_library()
      }
  }
}

fn encode_library(library: Library) -> json.Json {
  json.object([
    #("open", json.string(library.open)),
    #(
      "drawings",
      json.array(from: library.drawings, of: fn(drawing) {
        let #(name, source) = drawing
        json.object([
          #("name", json.string(name)),
          #("source", json.string(source)),
        ])
      }),
    ),
  ])
}

fn library_decoder() -> decode.Decoder(Library) {
  use open <- decode.field("open", decode.string)
  use drawings <- decode.field("drawings", decode.list(drawing_decoder()))
  decode.success(Library(open: open, drawings: drawings))
}

fn drawing_decoder() -> decode.Decoder(#(String, String)) {
  use name <- decode.field("name", decode.string)
  use source <- decode.field("source", decode.string)
  decode.success(#(name, source))
}
