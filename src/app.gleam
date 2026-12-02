//// Animator -- an application for program-generated drawings.

import builtins
import data
import drawing
import editor
import errors
import game
import gleam/float
import gleam/int
import gleam/list
import gleam/option.{type Option, None, Some}
import gleam/result
import gleam/string
import lustre
import lustre/attribute as attr
import lustre/effect.{type Effect}
import lustre/element.{type Element}
import lustre/element/html
import lustre/element/keyed
import lustre/event
import parser
import render.{type RenderPath}
import shape.{type Path}

/// Your app's public address, once you've deployed it in Problem 13, such as
/// "https://your-username.github.io/animator/".
pub const public_url = "https://fdonnelley.github.io/animator/"

/// Set to True if you would like your app's URL included in the course gallery.
pub const include_app_in_gallery = False

/// A link to your video from Problem 14, which anyone with the link can watch.
pub const video_url = "https://drive.google.com/file/d/1OShmP0WIyYeGWJZfYCHI7bDFn2JFuMVI/view?usp=sharing"

/// Set to True if you would like your video included in the course gallery.
pub const include_video_in_gallery = False

const default_code = "fn draw(shape_slider: Int) -> List(Path) {\n  [Path(Line(Point(0, 0), Point(100, 100)), 0, 10, 2)]\n}\n"

const stroke_color = "#e8d8b0"

// ── Model ──────────────────────────────────────────────────────────────────────

pub type Model {
  Model(
    // The code in the editor.
    source: String,
    // Whether the code editor is shown.
    code_open: Bool,
    // Value passed to draw. Range inputs use 0 and 100 as the ends.
    shape_slider: Int,
    // Playback rate. 1.0 is normal; the slider runs from -2 to 2.
    speed: Float,
    // Parse or evaluation failure for the current source. None means it drew.
    error: Option(String),
    // Name of the drawing open in the editor.
    open: String,
    // Every drawing, in menu order: name and the source text the user typed.
    drawings: List(#(String, String)),
    // Bumps when the new-drawing prompt is cancelled, so the menu snaps back.
    select_rev: Int,
  )
}

pub type Msg {
  SetCode(String)
  SetShape(String)
  SetSpeed(String)
  ResetClock
  SelectDrawing(String)
  CreateDrawing(String)

  // Layout controls
  ToggleCode
}

// ── Init ───────────────────────────────────────────────────────────────────────

pub fn init(_flags: Nil) -> #(Model, Effect(Msg)) {
  let library = data.load()
  let assert Ok(source) = data.source_of(library, library.open)
  let base =
    Model(
      source: source,
      code_open: True,
      shape_slider: 0,
      speed: 1.0,
      error: None,
      open: library.open,
      drawings: library.drawings,
      select_rev: 0,
    )
  // Draw the open program without writing. The seed stays unstored until an
  // edit, a switch, or a new drawing. Mounting alone does not draw.
  let #(model, draw) = apply_source(base, source, base.shape_slider, False)
  #(
    model,
    effect.batch([
      editor.mount(source, SetCode),
      draw,
    ]),
  )
}

// Parse and evaluate a draw function at the given shape-slider value, returning
// the rendered paths on success, or a human-readable message on failure.
fn run_source(shape_slider: Int, source: String) -> Result(List(Path), String) {
  case parser.parse_program(source, builtins.global_frame()) {
    Error(msg) -> Error(msg)
    Ok(program) ->
      drawing.try_draw(shape_slider, program)
      // Convert Error(EvalError) to Error(String) with a useful error message.
      |> result.map_error(errors.error_message)
  }
}

// ── Update ─────────────────────────────────────────────────────────────────────

pub fn update(model: Model, msg: Msg) -> #(Model, Effect(Msg)) {
  case msg {
    ToggleCode -> #(Model(..model, code_open: !model.code_open), effect.none())

    // Every edit draws and is saved, including a comment-only edit and a
    // parse failure. The stored text is what the editor sent, not a reparse.
    SetCode(text) -> {
      let drawings = replace_open(model.drawings, model.open, text)
      let #(next, draw) =
        apply_source(
          Model(..model, drawings: drawings),
          text,
          model.shape_slider,
          False,
        )
      #(next, effect.batch([draw, save_library(next)]))
    }

    // The input and change events can both report the final slider value.
    SetShape(raw) ->
      case int.parse(raw) {
        Ok(n) if n != model.shape_slider ->
          apply_source(model, model.source, n, True)
        _ -> #(model, effect.none())
      }

    // Change the clock rate only. Do not re-run draw or replace the paths.
    // A range input reports whole ends as "2" and "-2", which float.parse
    // rejects, so those fall through to int.parse.
    SetSpeed(raw) ->
      case parse_rate(raw) {
        Error(_) -> #(model, effect.none())
        Ok(rate) -> #(
          Model(..model, speed: rate),
          effect.from(fn(_) { render.set_speed(rate) }),
        )
      }

    ResetClock -> #(model, effect.from(fn(_) { render.reset_clock() }))

    SelectDrawing(name) -> open_drawing(model, name)

    CreateDrawing(raw) -> create_drawing(model, string.trim(raw))
  }
}

fn open_drawing(model: Model, name: String) -> #(Model, Effect(Msg)) {
  case name {
    // Ask for a name. Cancel and a blank entry both come back as "".
    "" -> #(
      model,
      effect.from(fn(dispatch) {
        dispatch(CreateDrawing(data.prompt_drawing_name()))
      }),
    )
    _ ->
      case list.key_find(model.drawings, name) {
        Error(_) -> #(model, effect.none())
        Ok(source) -> {
          let next = Model(..model, open: name, source: source)
          #(
            next,
            effect.batch([
              editor.mount(source, SetCode),
              effect.from(fn(dispatch) { dispatch(SetCode(source)) }),
              save_library(next),
            ]),
          )
        }
      }
  }
}

fn create_drawing(model: Model, name: String) -> #(Model, Effect(Msg)) {
  let taken = case list.key_find(model.drawings, name) {
    Ok(_) -> True
    Error(_) -> False
  }
  case name == "" || taken {
    True -> #(Model(..model, select_rev: model.select_rev + 1), effect.none())
    False -> {
      let drawings = list.append(model.drawings, [#(name, default_code)])
      let next =
        Model(
          ..model,
          open: name,
          source: default_code,
          drawings: drawings,
          select_rev: model.select_rev + 1,
        )
      #(
        next,
        effect.batch([
          editor.mount(default_code, SetCode),
          effect.from(fn(dispatch) { dispatch(SetCode(default_code)) }),
          save_library(next),
        ]),
      )
    }
  }
}

fn save_library(model: Model) -> Effect(Msg) {
  let library = data.Library(open: model.open, drawings: model.drawings)
  effect.from(fn(_) { data.save(library) })
}

fn replace_open(
  drawings: List(#(String, String)),
  open: String,
  source: String,
) -> List(#(String, String)) {
  list.map(drawings, fn(drawing) {
    let #(name, previous) = drawing
    case name == open {
      True -> #(name, source)
      False -> #(name, previous)
    }
  })
}

// Store the editor text, then push the drawing. A failure clears the canvas.
fn apply_source(
  model: Model,
  source: String,
  shape_slider: Int,
  restart_playback: Bool,
) -> #(Model, Effect(Msg)) {
  case run_source(shape_slider, source) {
    Ok(paths) -> #(
      Model(..model, source: source, shape_slider: shape_slider, error: None),
      effect.from(fn(_) {
        render.set_drawing(to_render(paths))
        case restart_playback {
          True -> render.restart_playback()
          False -> Nil
        }
        game.use_level(paths)
      }),
    )
    Error(message) -> #(
      Model(
        ..model,
        source: source,
        shape_slider: shape_slider,
        error: Some(message),
      ),
      effect.from(fn(_) {
        render.set_drawing([])
        game.stop()
      }),
    )
  }
}

fn parse_rate(raw: String) -> Result(Float, Nil) {
  case float.parse(raw) {
    Ok(rate) -> Ok(rate)
    Error(_) ->
      case int.parse(raw) {
        Ok(n) -> Ok(int.to_float(n))
        Error(_) -> Error(Nil)
      }
  }
}

fn to_render(paths: List(Path)) -> List(RenderPath) {
  list.map(paths, render.render_path(_, stroke_color))
}

// ── View ──────────────────────────────────────────────────────────────────
//
// Two side-by-side panes: the code editor on the left and its rendered output on
// the right. The code column can be hidden to expand the right pane.

pub fn view(model: Model) -> Element(Msg) {
  let app_class = case model.code_open {
    True -> "app"
    False -> "app code-hidden"
  }
  // The code column still exists even when hidden (CSS collapses it) so the
  // mounted CodeMirror editor keeps its state across show/hide.
  html.div([attr.class(app_class)], [
    html.div([attr.class("code-col")], [
      editor.view_panel(ToggleCode),
    ]),
    view_anim(model),
  ])
}

fn view_anim(model: Model) -> Element(Msg) {
  html.div([attr.class("canvas-area")], [
    html.div([attr.class("stage")], [
      view_reveal_code(model),
      html.canvas([
        attr.id("animation-canvas"),
        attr.attribute("tabindex", "0"),
        attr.attribute(
          "aria-label",
          "Animator drawing canvas. Press Space to play Cinder.",
        ),
        attr.class("canvas"),
      ]),
      html.canvas([
        attr.id("cinder-canvas"),
        attr.class("canvas cinder-layer"),
      ]),
      view_error(model.error),
    ]),
    view_controls(model),
  ])
}

fn view_controls(model: Model) -> Element(Msg) {
  html.div([attr.class("controls")], [
    view_drawing_select(model),
    view_slider(
      "Shape",
      "shape-slider",
      "0",
      "100",
      "1",
      int.to_string(model.shape_slider),
      SetShape,
    ),
    view_slider(
      "Speed",
      "speed-slider",
      "-2",
      "2",
      "0.1",
      float.to_string(model.speed),
      SetSpeed,
    ),
    html.button(
      [
        attr.class("icon-btn"),
        attr.attribute("title", "Replay"),
        event.on_click(ResetClock),
      ],
      [html.text("Replay")],
    ),
    html.span([attr.class("control-hint")], [
      html.text("Focus the canvas · Space to play Cinder"),
    ]),
  ])
}

fn view_drawing_select(model: Model) -> Element(Msg) {
  keyed.div([], [
    #(
      model.open <> int.to_string(model.select_rev),
      html.select(
        [
          attr.class("drawing-select"),
          attr.attribute("data-test-id", "drawing-select"),
          attr.value(model.open),
          event.on_change(SelectDrawing),
        ],
        list.append(
          list.map(model.drawings, fn(drawing) {
            let #(name, _source) = drawing
            // The select's value is applied before its options exist, so the
            // matching option is marked selected or the menu falls back to
            // the first drawing after a reload or a switch.
            html.option(
              [attr.value(name), attr.selected(name == model.open)],
              name,
            )
          }),
          [html.option([attr.value("")], "New drawing…")],
        ),
      ),
    ),
  ])
}

fn view_slider(
  label: String,
  test_id: String,
  min: String,
  max: String,
  step: String,
  value: String,
  on_value: fn(String) -> Msg,
) -> Element(Msg) {
  html.label([attr.class("control")], [
    html.span([attr.class("control-label")], [html.text(label)]),
    html.input([
      attr.type_("range"),
      attr.min(min),
      attr.max(max),
      attr.step(step),
      attr.value(value),
      attr.attribute("data-test-id", test_id),
      event.on_input(on_value),
      event.on_change(on_value),
    ]),
    html.span([attr.class("control-value")], [html.text(value)]),
  ])
}

fn view_error(error: Option(String)) -> Element(Msg) {
  case error {
    None -> element.none()
    Some(message) ->
      html.p([attr.class("draw-error"), attr.role("alert")], [
        html.text(message),
      ])
  }
}

// The button that brings the code column back, overlaid on the top-left of the
// right pane. Nothing is rendered while the column is already showing (its own
// header holds the button that hides it).
fn view_reveal_code(model: Model) -> Element(Msg) {
  case model.code_open {
    True -> element.none()
    False ->
      html.button(
        [
          attr.class("icon-btn reveal-code"),
          attr.attribute("title", "Show code"),
          event.on_click(ToggleCode),
        ],
        [html.text("⟩")],
      )
  }
}

// ── Main ───────────────────────────────────────────────────────────────────────

pub fn main() -> Nil {
  let app = lustre.application(init, update, view)
  let assert Ok(_) = lustre.start(app, "#app", Nil)
  Nil
}
