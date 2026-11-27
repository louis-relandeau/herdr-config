import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, window, checking } from "herdr";

export default class FocusDots extends View {
  init(_props, cx) {
    this.active = window()?.active ?? true;
    if (checking()) return;
    cx.timer.every(250, (cx) => {
      const a = window()?.active ?? true;
      if (a !== this.active) { this.active = a; cx.notify(); }
    });
  }

  render() {
    const t = theme();
    const dot = (id) => div().id(id).size(3).rounded(2).bg(t.accent)
      .opacity(this.active ? 0.55 : 0).transition("opacity", { duration: 260, easing: "ease-out" });
    return h_flex().size_full().px(3).items_center().justify_between()
      .child(dot("l")).child(dot("r"));
  }
}
