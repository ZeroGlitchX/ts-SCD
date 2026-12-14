/** Connects browser gamepads to the controller setup dialog and the emulated pad. */
import { ButtonTest, testOrder, bind, bindings, controls, mappedInputs, padLayout, padName, profileId, readInputs,
    type Bindings } from "./gamepads.js";
import type { Button } from "./io.js";
import { find } from "./dom.js";

const dialog = find<HTMLDialogElement>("#pad-dialog");
const type = find<HTMLSelectElement>("#pad-type");
const select = find<HTMLSelectElement>("#pad-select");
const defaults = find<HTMLButtonElement>("#pad-defaults");
const grid = find("#bindings");
const labels = {
    up: "Up", down: "Down", left: "Left", right: "Right",
    a: "A", b: "B", c: "C", start: "Start", x: "X", y: "Y", z: "Z", mode: "Mode",
    l: "L shoulder", r: "R shoulder"
};
const label = (code: string) => code[0] === "B" ? "Button " + code.slice(1) : "Axis " + code.slice(1);
const setText = (el: Node, value: string) => { if (el.textContent !== value) el.textContent = value; };
export const sixButtons = () => type.value === "6";
export const configuring = () => dialog.open;

interface ControllerHost {
    preference(name: string, fallback: string): string;
    remember(name: string, value: string): void;
    setHeld(buttons: Button[]): void;
    suspend(): void;
    resume(): void;
    changeType(): void;
}

export function setupControllers({ preference, remember, setHeld, suspend, resume, changeType }: ControllerHost) {
    const profiles = new Map<string, Bindings>();
    const buttons = new Map<Button, HTMLButtonElement>();
    let desired = preference("pad", "");
    let devices = "", polling = 0, resumeAfter = false, blocked = false;
    let active: Gamepad | undefined;
    let capture: Button | undefined;
    let previous = new Map<number, string[]>();
    let test: ButtonTest | undefined;
    let lastStep: string | undefined, testNotice: string | undefined;
    const testButton = find<HTMLButtonElement>("#pad-test");
    const results = find("#test-results");
    const apply = find<HTMLButtonElement>("#test-apply");
    function profile(pad: Gamepad) {
        const id = profileId(pad);
        let map = profiles.get(id);
        if (!map) {
            map = bindings(pad, preference("bindings_" + id, ""));
            profiles.set(id, map);
        }
        return map;
    }

    function layout(value: string) {
        type.value = value === "6" ? "6" : "3";
        document.body.dataset.buttons = type.value;
        capture = undefined;
        changeType();
    }
    let preferred = preference("buttons", "6");
    let temporary = false;
    function chooseLayout(value: string) {
        layout(value);
        if (!temporary) {
            preferred = type.value;
            remember("buttons", preferred);
        }
    }
    function forCartridge(product?: string) {
        return padLayout(product, preferred);
    }
    function applyLayout(pad = forCartridge()) {
        temporary = pad.temporary;
        find("#pad-compat").hidden = !temporary;
        if (temporary) type.setAttribute("aria-describedby", "pad-compat");
        else type.removeAttribute("aria-describedby");
        layout(pad.buttons);
    }
    applyLayout();
    type.onchange = () => {
        chooseLayout(type.value);
        update();
    };

    for (const key of controls) {
        const button = document.createElement("button");
        button.dataset.bind = key;
        button.append(labels[key], document.createElement("small"));
        button.onclick = () => {
            capture = capture === key ? undefined : key;
            update();
        };
        buttons.set(key, button);
        grid.append(button);
    }

    function options(pads: Gamepad[]) {
        const list = JSON.stringify(pads.map(p => [p.index, profileId(p)]));
        if (list === devices) return;
        devices = list;
        select.replaceChildren(new Option("Automatic · last pad used", ""));
        for (const pad of pads) {
            const option = new Option(padName(pad) + " · " + (pad.mapping || "USB / raw"), profileId(pad));
            option.title = pad.id;
            select.add(option);
        }
        if (desired && !pads.some(p => profileId(p) === desired)) {
            select.add(new Option("Selected pad disconnected", desired));
        }
        select.value = desired;
    }

    function showTest(draft?: ButtonTest) {
        test = draft;
        testNotice = lastStep = undefined;
        capture = undefined;
        find("#pad-heading").textContent = test ? "Button test" : "Gamepad setup";
        find("#pad-options").hidden = find("#pad-actions").hidden = !!test;
        find("#button-test").hidden = !test;
        grid.hidden = !!test || !active;
        if (test) {
            results.replaceChildren(...testOrder.map(key => {
                const cell = document.createElement("div");
                cell.append(labels[key], document.createElement("small"));
                return cell;
            }));
            find("#test-cancel").focus();
        } else if (dialog.open) testButton.focus();
    }

    function runTest(test: ButtonTest, pad: Gamepad, inputs: string[]) {
        test.sample(inputs);
        const { results: codes, current, conflict } = test;
        const step = codes.length;
        const state = [step, conflict, test.needsRelease].join();
        if (state === lastStep) return;
        lastStep = state;
        for (let i = 0; i < testOrder.length; i++) {
            const cell = results.children[i];
            if (i === step) cell.setAttribute("aria-current", "step");
            else cell.removeAttribute("aria-current");
            setText(cell.lastChild!, i < step ? codes[i] || "Skip" : i === step ? "Press" : "—");
        }
        find<HTMLButtonElement>("#test-back").disabled = !step;
        find("#test-skip").hidden = !current;
        apply.hidden = !!current || test.needsRelease;
        let hint;
        if (test.needsRelease) {
            hint = current ? "Release the controls to continue." : "Release the last button to finish.";
        } else if (current) {
            const instruction = conflict === "multiple" ? "Release and press one control at a time." :
                conflict ? `Already used for ${labels[conflict]}. Try again or skip.` :
                "Release between presses. Skip any missing control.";
            hint = `${step + 1} of ${testOrder.length} · Press ${labels[current]}. ${instruction}`;
        } else {
            const draft = test.mapping(profile(pad));
            apply.disabled = !draft;
            setText(apply, draft ? `Apply ${draft.six ? 6 : 3} buttons` : "Apply");
            hint = draft ?
                "Review your mapping. To use a shoulder button, assign it manually in setup." :
                "To apply, go back and enter all directions, A, B, C and Start. Enter all of X, Y and Z or skip all three.";
        }
        setText(find("#pad-help"), hint);
    }

    testButton.onclick = () => {
        if (!active) return;
        showTest(new ButtonTest(readInputs(active)));
        update();
    };
    find("#test-back").onclick = () => { test?.back(); update(); };
    find("#test-skip").onclick = () => { test?.skip(); update(); };
    find("#test-cancel").onclick = () => { showTest(); update(); };
    apply.onclick = () => {
        if (!active || !test) return;
        const draft = test.mapping(profile(active));
        if (!draft) return;
        const id = profileId(active);
        profiles.set(id, draft.map);
        remember("bindings_" + id, JSON.stringify(draft.map));
        chooseLayout(draft.six ? "6" : "3");
        showTest();
        update();
    };

    function monitor(pad: Gamepad | undefined, inputs: string[], newlyPressed: string[], message: string) {
        testButton.disabled = defaults.disabled = !pad;
        grid.hidden = !!test || !pad;
        const name = find("#pad-name");
        setText(name, pad ? padName(pad) : "No controller detected");
        if (name.title !== (pad?.id ?? "")) name.title = pad?.id ?? "";
        setText(find("#pad-signal"), inputs.length ? inputs.map(label).join(" + ") :
            pad ? "Waiting for input" : "No input");
        if (!pad) {
            setText(find("#pad-help"), message || testNotice || "Press a button on each controller to make it available here.");
            return;
        }
        if (test) return runTest(test, pad, inputs);
        if (capture || newlyPressed.length) testNotice = undefined;
        const map = profile(pad);
        if (capture && newlyPressed.length === 1) {
            bind(map, capture, newlyPressed[0]);
            remember("bindings_" + profileId(pad), JSON.stringify(map));
            capture = undefined;
        }
        setText(find("#pad-help"), capture ?
            `Press a control for ${labels[capture]}. Select the same slot again to cancel.` :
            testNotice || "Press a control to test it. Select a slot to reassign it. Changes are saved on this device.");
        const held = mappedInputs(map, inputs, sixButtons());
        for (const [key, button] of buttons) {
            button.hidden = !sixButtons() && ["x", "y", "z", "mode"].includes(key);
            button.classList.toggle("held", held.includes(key));
            const pressed = String(capture === key);
            if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
            setText(button.lastChild!, capture === key ? "Press…" : map[key].join(" / ") || "Assign");
        }
    }

    function update() {
        cancelAnimationFrame(polling);
        let pads: Gamepad[] = [], message = "";
        try {
            if (!navigator.getGamepads) {
                message = window.isSecureContext ? "This browser has no gamepad support." :
                    "Use HTTPS, localhost or the offline build to access gamepads.";
            } else pads = Array.from(navigator.getGamepads()).filter((p): p is Gamepad => !!p?.connected);
        } catch { message = "Gamepad access is blocked by the browser."; }
        options(pads);
        const states = pads.map(pad => {
            const inputs = readInputs(pad);
            const last = previous.get(pad.index) ?? [];
            return { pad, inputs, pressed: inputs.filter(code => !last.includes(code)) };
        });
        previous = new Map(states.map(state => [state.pad.index, state.inputs]));
        // A new press claims automatic mode. Ignore movement on another pad during assignment.
        const current = states.find(s => active && s.pad.index === active.index && s.pad.id === active.id);
        // A guided test belongs to a single connected device, even in automatic mode.
        if (test && (!active || !current || profileId(current.pad) !== profileId(active))) {
            showTest();
            testNotice = "Controller disconnected. The test ended without saving.";
        }
        const selected = test ? current : desired ? states.find(s => profileId(s.pad) === desired) :
            (!capture && states.find(s => s.pressed.length)) || current || states[0];
        const pad = selected?.pad;
        if (pad?.index !== active?.index || pad?.id !== active?.id) capture = undefined;
        active = pad;
        const inputs = selected?.inputs ?? [];
        setText(find("#gamepad"), pad ? padName(pad) : message ? "Unavailable" : "Not connected");
        if (dialog.open) monitor(pad, inputs, selected?.pressed ?? [], message);
        const held = pad ? mappedInputs(profile(pad), inputs, sixButtons()) : [];
        // Some raw controllers rest with an unassigned trigger axis at -1.
        if (!held.length) blocked = false;
        const focused = document.hasFocus();
        const playable = pad && focused && !blocked && !dialog.open &&
            !["paused", "fault"].includes(document.body.dataset.state ?? "");
        setHeld(playable ? held : []);
        if (focused && (pads.length || dialog.open)) polling = requestAnimationFrame(update);
    }

    select.onchange = () => {
        testNotice = undefined;
        desired = select.value;
        devices = "";
        remember("pad", desired);
        capture = undefined;
        update();
    };
    defaults.onclick = () => {
        if (!active) return;
        const id = profileId(active);
        profiles.set(id, bindings(active));
        remember("bindings_" + id, "");
        capture = undefined;
        update();
    };
    find("#pad-setup").onclick = () => {
        testNotice = undefined;
        resumeAfter = document.body.dataset.state === "running";
        suspend();
        dialog.showModal();
        update();
    };
    find("#pad-done").onclick = () => dialog.close();
    dialog.onclose = () => {
        if (test) showTest();
        capture = undefined;
        blocked = true;
        if (resumeAfter && document.hasFocus() && document.body.dataset.state === "paused") resume();
        update();
    };
    window.addEventListener("blur", () => {
        cancelAnimationFrame(polling);
        if (test) showTest();
        capture = undefined;
        resumeAfter = false;
        previous.clear();
        setHeld([]);
    });
    for (const event of ["focus", "gamepadconnected", "gamepaddisconnected"]) {
        window.addEventListener(event, update);
    }
    update();
    return { forCartridge, applyLayout };
}
