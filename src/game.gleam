//// The cinder that climbs copies of a drawing. Space starts the climb. The
//// cinder stays still until the first copy has formed, then the arrows move
//// it and jump. Every Line is a floor and a wall. This module only collects
//// the lines and hands them to the play loop.

import gleam/list
import shape.{type Path, Line, Point}

type Seg {
  Seg(
    x1: Float,
    y1: Float,
    x2: Float,
    y2: Float,
    start: Float,
    end: Float,
    thickness: Float,
  )
}

/// Remember these paths. The original drawing keeps animating until Space.
pub fn use_level(paths: List(Path)) -> Nil {
  set_level(segments(paths))
}

/// Stop the climb and clear the cinder. Used when the program does not parse.
pub fn stop() -> Nil {
  clear_level()
}

@external(javascript, "./game_ffi.mjs", "setLevel")
fn set_level(segments: List(Seg)) -> Nil

@external(javascript, "./game_ffi.mjs", "clearLevel")
fn clear_level() -> Nil

fn segments(paths: List(Path)) -> List(Seg) {
  list.filter_map(paths, segment)
}

fn segment(path: Path) -> Result(Seg, Nil) {
  case path.shape {
    Line(Point(x1, y1), Point(x2, y2)) ->
      Ok(Seg(x1, y1, x2, y2, path.start, path.end, path.thickness))
  }
}
