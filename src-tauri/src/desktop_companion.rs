use serde::Serialize;
use uiautomation::{
    clipboards::Clipboard,
    core::{UIAutomation, UIElement},
    patterns::{UIInvokePattern, UIValuePattern},
    types::ControlType,
};
use std::{fs::OpenOptions, io::Write, path::PathBuf};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

fn log_path() -> PathBuf {
    std::env::temp_dir().join("maggotclaw-companion-debug.log")
}

fn log(msg: &str) {
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(log_path()) {
        let _ = writeln!(f, "{}", msg);
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Target {
    Claude,
    Codex,
    ChatGpt,
    Antigravity,
    Focused,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum ButtonNameMatch {
    Exact,
    Prefix,
    Contains,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum OpenAiMode {
    Codex,
    ChatGpt,
    ChatGptWork,
}

impl OpenAiMode {
    fn target(self) -> Target {
        match self {
            OpenAiMode::Codex => Target::Codex,
            OpenAiMode::ChatGpt | OpenAiMode::ChatGptWork => Target::ChatGpt,
        }
    }

    fn composer_name(self) -> &'static str {
        match self {
            OpenAiMode::Codex => "Do anything",
            OpenAiMode::ChatGpt => "Message ChatGPT",
            OpenAiMode::ChatGptWork => "Work with ChatGPT",
        }
    }
}

fn openai_mode_from_label(label: &str) -> Option<OpenAiMode> {
    match label {
        "Switch mode, current mode: Codex" => Some(OpenAiMode::Codex),
        "Switch mode, current mode: ChatGPT" => Some(OpenAiMode::ChatGpt),
        "Switch mode, current mode: ChatGPT Work" => Some(OpenAiMode::ChatGptWork),
        _ => None,
    }
}

fn unique_openai_mode<'a>(labels: impl IntoIterator<Item = &'a str>) -> Option<OpenAiMode> {
    let mut modes: Vec<OpenAiMode> = labels
        .into_iter()
        .filter_map(openai_mode_from_label)
        .collect();
    modes.sort_unstable();
    modes.dedup();
    (modes.len() == 1).then(|| modes[0])
}

fn class_has_token(class_name: &str, token: &str) -> bool {
    class_name.split_whitespace().any(|part| part == token)
}

fn button_name_matches(
    name: &str,
    names: &[&str],
    name_match: ButtonNameMatch,
    exclude: &[&str],
) -> bool {
    let lower = name.to_ascii_lowercase();
    !exclude.iter().any(|word| lower.contains(word))
        && names.iter().any(|candidate| match name_match {
            ButtonNameMatch::Exact => lower == *candidate,
            ButtonNameMatch::Prefix => lower.starts_with(candidate),
            ButtonNameMatch::Contains => lower.contains(candidate),
        })
}

impl Target {
    fn label(self) -> &'static str {
        match self {
            Target::Claude => "Claude — desktop app",
            Target::Codex => "Codex — current Windows task",
            Target::ChatGpt => "ChatGPT — desktop app",
            Target::Antigravity => "Antigravity IDE — current Windows task",
            Target::Focused => "Focused text box",
        }
    }

    fn short_name(self) -> &'static str {
        match self {
            Target::Claude => "Claude",
            Target::Codex => "Codex",
            Target::ChatGpt => "ChatGPT",
            Target::Antigravity => "Antigravity",
            Target::Focused => "Focused",
        }
    }

    fn copy_button_names(self) -> &'static [&'static str] {
        match self {
            Target::Claude => &["copy"],
            Target::Codex => &["copy"],
            Target::ChatGpt => &["copy"],
            Target::Antigravity => &["copy response"],
            Target::Focused => &["copy"],
        }
    }

    fn copy_button_match(self) -> ButtonNameMatch {
        match self {
            // In the OpenAI desktop app, assistant replies use "Copy", while
            // the author's messages use "Copy message". A contains match
            // counts the author's newly sent message as a completed answer.
            Target::Codex | Target::ChatGpt | Target::Antigravity => ButtonNameMatch::Exact,
            Target::Claude | Target::Focused => ButtonNameMatch::Contains,
        }
    }

    fn stop_button_names(self) -> &'static [&'static str] {
        match self {
            Target::Claude => &["stop"],
            Target::Codex => &["stop"],
            Target::ChatGpt => &["stop"],
            Target::Antigravity => &["stop"],
            Target::Focused => &["stop"],
        }
    }

    fn stop_button_match(self) -> ButtonNameMatch {
        match self {
            Target::Codex | Target::ChatGpt => ButtonNameMatch::Exact,
            Target::Claude | Target::Antigravity | Target::Focused => ButtonNameMatch::Prefix,
        }
    }
}

#[derive(Serialize)]
pub struct ConversationTargetStatus {
    pub found: bool,
    pub ready: bool,
    pub name: String,
    pub label: String,
    pub detail: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationResponseState {
    pub busy: bool,
    pub has_completed_response: bool,
    pub completed_response_count: usize,
}

fn automation() -> Result<UIAutomation, String> {
    UIAutomation::new()
        .or_else(|_| UIAutomation::new_direct())
        .map_err(|_| "Windows accessibility could not start.".to_string())
}

/// The program a window belongs to.
///
/// Two entirely different programs put a window on screen called "Claude" —
/// the chat app and Claude Code — so the title cannot tell them apart. Asking
/// Windows for a window named "Claude" returns whichever one it happens to
/// hand back, and it does not always hand back the same one. That is why the
/// companion sometimes talked to the wrong program and read the author's own
/// words back to him: in Claude Code every message sits on the left, so the
/// left-is-the-assistant rule finds his own text and believes it.
fn window_executable(window: &UIElement) -> Option<String> {
    use windows::Win32::Foundation::{CloseHandle, MAX_PATH};
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;

    let handle: HWND = window.get_native_window_handle().ok()?.into();
    let mut pid: u32 = 0;
    unsafe { GetWindowThreadProcessId(handle, Some(&mut pid)) };
    if pid == 0 {
        return None;
    }
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = [0u16; MAX_PATH as usize];
        let mut length = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            windows::core::PWSTR(buffer.as_mut_ptr()),
            &mut length,
        );
        let _ = CloseHandle(process);
        ok.ok()?;
        Some(String::from_utf16_lossy(&buffer[..length as usize]))
    }
}

/// The Claude chat app installs through the Microsoft Store, so its program
/// lives under WindowsApps. Claude Code does not.
fn is_chat_app(window: &UIElement) -> bool {
    window_executable(window)
        .map(|path| {
            let lower = path.to_lowercase();
            lower.contains("windowsapps") && lower.ends_with("claude.exe")
        })
        .unwrap_or(false)
}

fn claude_window(automation: &UIAutomation) -> Result<UIElement, String> {
    let windows = automation
        .create_matcher()
        .control_type(ControlType::Window)
        .match_name("Claude")
        .depth(3)
        .timeout(0)
        .find_all()
        .map_err(|_| "The Claude desktop window is not open.".to_string())?;

    // The message box, which is a Group rather than a text field — asking for
    // an Edit control finds nothing at all in this app.
    let ready = |window: &UIElement| {
        automation
            .create_matcher()
            .from(window.clone())
            .control_type(ControlType::Group)
            .match_name("Prompt")
            .depth(40)
            .timeout(0)
            .find_first()
            .is_ok()
    };

    // The chat app wins outright, whatever else is on screen.
    if let Some(window) = windows.iter().find(|window| is_chat_app(window) && ready(window)) {
        return Ok(window.clone());
    }
    if windows.iter().any(is_chat_app) {
        return Err("The Claude chat app is open, but its message box is not ready yet.".to_string());
    }
    // No chat app running. Rather than silently drive Claude Code — which
    // looks similar and reads back wrong — say which program is missing.
    if windows.is_empty() {
        return Err("The Claude chat app is not open.".to_string());
    }
    Err("A window called Claude is open, but it is not the Claude chat app — \
         open the Claude desktop app and try again."
        .to_string())
}

fn is_openai_app(window: &UIElement) -> bool {
    window_executable(window)
        .and_then(|path| {
            path.rsplit(['\\', '/'])
                .next()
                .map(|name| name.eq_ignore_ascii_case("ChatGPT.exe"))
        })
        .unwrap_or(false)
}

fn chatgpt_windows(automation: &UIAutomation) -> Result<Vec<UIElement>, String> {
    let titled = automation
        .create_matcher()
        .control_type(ControlType::Window)
        .match_name("ChatGPT")
        .depth(3)
        .timeout(0)
        .find_all()
        .map_err(|_| "The ChatGPT desktop window is not open.".to_string())?;
    let windows: Vec<UIElement> = titled.into_iter().filter(is_openai_app).collect();
    if windows.is_empty() {
        Err("The ChatGPT desktop app is not open.".to_string())
    } else {
        Ok(windows)
    }
}

fn openai_mode(automation: &UIAutomation, window: &UIElement) -> Result<OpenAiMode, String> {
    let labels: Vec<String> = automation
        .create_matcher()
        .from(window.clone())
        .control_type(ControlType::Button)
        .filter_fn(Box::new(|element: &UIElement| {
            Ok(element.is_enabled().unwrap_or(false)
                && !element.is_offscreen().unwrap_or(true))
        }))
        .depth(40)
        .timeout(0)
        .find_all()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|element| element.get_name().ok())
        .collect();
    unique_openai_mode(labels.iter().map(String::as_str)).ok_or_else(|| {
        "ChatGPT is open, but its current Codex or ChatGPT mode could not be confirmed. \
         Open the mode switch once and try again."
            .to_string()
    })
}

fn select_openai_window(
    automation: &UIAutomation,
    requested: Option<Target>,
) -> Result<(Target, UIElement), String> {
    let windows = chatgpt_windows(automation)?;
    let mut classified: Vec<(Target, UIElement)> = windows
        .into_iter()
        .filter_map(|window| {
            openai_mode(automation, &window)
                .ok()
                .map(|mode| (mode.target(), window))
        })
        .collect();

    if let Some(target) = requested {
        let saw_other_mode = classified.iter().any(|(found, _)| *found != target);
        classified.retain(|(found, _)| *found == target);
        if classified.is_empty() {
            return if saw_other_mode {
                Err(format!(
                    "ChatGPT is open, but it is showing {} rather than {}.",
                    if target == Target::Codex {
                        "ChatGPT"
                    } else {
                        "Codex"
                    },
                    target.short_name()
                ))
            } else {
                Err(format!(
                    "ChatGPT is open, but the {} mode and message box are not ready yet.",
                    target.short_name()
                ))
            };
        }
    }

    if classified.len() == 1 {
        return Ok(classified.remove(0));
    }

    let foreground: HWND = unsafe { GetForegroundWindow() };
    let foreground_matches: Vec<(Target, UIElement)> = classified
        .iter()
        .filter(|(_, window)| {
            window
                .get_native_window_handle()
                .ok()
                .map(|handle| handle.into())
                == Some(foreground)
        })
        .cloned()
        .collect();
    if foreground_matches.len() == 1 {
        return Ok(foreground_matches[0].clone());
    }

    if classified.is_empty() {
        Err(
            "ChatGPT is open, but its current Codex or ChatGPT mode could not be confirmed."
                .to_string(),
        )
    } else {
        Err(
            "More than one ChatGPT window is ready. Bring the one you want to the front and try again."
                .to_string(),
        )
    }
}

fn codex_window(automation: &UIAutomation) -> Result<UIElement, String> {
    select_openai_window(automation, Some(Target::Codex)).map(|(_, window)| window)
}

fn chatgpt_window(automation: &UIAutomation) -> Result<UIElement, String> {
    select_openai_window(automation, Some(Target::ChatGpt)).map(|(_, window)| window)
}

fn openai_window(automation: &UIAutomation) -> Result<(Target, UIElement), String> {
    select_openai_window(automation, None)
}

fn same_window(first: &UIElement, second: &UIElement) -> bool {
    match (
        first
            .get_native_window_handle()
            .ok()
            .map(|handle| -> HWND { handle.into() }),
        second
            .get_native_window_handle()
            .ok()
            .map(|handle| -> HWND { handle.into() }),
    ) {
        (Some(first), Some(second)) => first == second,
        _ => false,
    }
}

fn ensure_openai_target(
    automation: &UIAutomation,
    target: Target,
    window: &UIElement,
) -> Result<OpenAiMode, String> {
    let mode = openai_mode(automation, window)?;
    if mode.target() == target {
        Ok(mode)
    } else {
        Err(format!(
            "{} mode changed before the message could be sent. Nothing was sent.",
            target.short_name()
        ))
    }
}

fn current_openai_composer_name(
    automation: &UIAutomation,
    target: Target,
    window: &UIElement,
) -> Result<&'static str, String> {
    ensure_openai_target(automation, target, window).map(OpenAiMode::composer_name)
}

fn is_live_prosemirror(element: &UIElement, expected_name: &str) -> bool {
    element.get_name().ok().as_deref() == Some(expected_name)
        && element
            .get_classname()
            .map(|name| class_has_token(&name, "ProseMirror"))
            .unwrap_or(false)
        && element.is_enabled().unwrap_or(false)
        && !element.is_offscreen().unwrap_or(true)
}

fn openai_composer_for_mode(
    automation: &UIAutomation,
    window: UIElement,
    expected_name: &'static str,
) -> Result<UIElement, String> {
    let matches_composer = move |element: &UIElement| Ok(is_live_prosemirror(element, expected_name));

    if let Ok(input) = automation
        .create_matcher()
        .from(window.clone())
        .control_type(ControlType::Edit)
        .filter_fn(Box::new(matches_composer))
        .depth(40)
        .timeout(0)
        .find_first()
    {
        return Ok(input);
    }

    automation
        .create_matcher()
        .from(window)
        .control_type(ControlType::Group)
        .filter_fn(Box::new(matches_composer))
        .depth(40)
        .timeout(0)
        .find_first()
        .map_err(|_| "The OpenAI message box is not ready yet.".to_string())
}

fn verify_same_openai_window(
    automation: &UIAutomation,
    target: Target,
    original: &UIElement,
) -> Result<(), String> {
    let current = select_openai_window(automation, Some(target))?.1;
    if same_window(original, &current) {
        Ok(())
    } else {
        Err(format!(
            "{} changed windows before the message could be sent. Nothing was sent.",
            target.short_name()
        ))
    }
}

fn antigravity_window(automation: &UIAutomation) -> Result<UIElement, String> {
    let windows = automation
        .create_matcher()
        .control_type(ControlType::Window)
        .filter_fn(Box::new(|element: &UIElement| {
            Ok(element
                .get_name()
                .map(|name| name.contains("Antigravity IDE"))
                .unwrap_or(false)
                || window_executable(element)
                    .map(|path| path.to_lowercase().contains("antigravity"))
                    .unwrap_or(false))
        }))
        .depth(3)
        .timeout(0)
        .find_all()
        .map_err(|_| "The Antigravity IDE window is not open.".to_string())?;

    if windows.is_empty() {
        let all_windows = automation
            .create_matcher()
            .control_type(ControlType::Window)
            .timeout(0)
            .find_all()
            .unwrap_or_default();
        let antigravity_titles: Vec<String> = all_windows
            .iter()
            .filter_map(|w| w.get_name().ok())
            .filter(|n| n.to_lowercase().contains("antigravity"))
            .collect();
        log(&format!(
            "antigravity matcher failed: enumerated {} windows, antigravity titles={:?}",
            all_windows.len(),
            antigravity_titles
        ));
        return Err("The Antigravity IDE window is not open.".to_string());
    }

    Ok(windows.into_iter().next().unwrap())
}

fn foreground_executable() -> Option<String> {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::Foundation::{CloseHandle, MAX_PATH};

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() { return None; }

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 { return None; }

        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = [0u16; MAX_PATH as usize];
        let mut length = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            windows::core::PWSTR(buffer.as_mut_ptr()),
            &mut length,
        );
        let _ = CloseHandle(process);
        ok.ok()?;
        Some(String::from_utf16_lossy(&buffer[..length as usize]))
    }
}

fn current_window(automation: &UIAutomation) -> Result<(Target, UIElement), String> {
    let exe = foreground_executable()
        .map(|s| s.to_lowercase())
        .unwrap_or_default();

    if exe.contains("claude") {
        let window = claude_window(automation)?;
        return Ok((Target::Claude, window));
    }
    if exe.contains("antigravity") {
        let window = antigravity_window(automation)?;
        return Ok((Target::Antigravity, window));
    }
    if exe.contains("chatgpt") || exe.contains("openai") {
        return openai_window(automation);
    }

    Err("The current window is not Claude, ChatGPT, Codex, or Antigravity IDE.".to_string())
}

fn focused_window(automation: &UIAutomation) -> Result<(Target, UIElement), String> {
    let exe = foreground_executable()
        .map(|s| s.to_lowercase())
        .unwrap_or_default();

    if exe.contains("claude") {
        let window = claude_window(automation)?;
        return Ok((Target::Claude, window));
    }
    if exe.contains("antigravity") {
        let window = antigravity_window(automation)?;
        return Ok((Target::Antigravity, window));
    }
    if exe.contains("chatgpt") || exe.contains("openai") {
        return openai_window(automation);
    }

    let windows = automation
        .create_matcher()
        .control_type(ControlType::Window)
        .timeout(0)
        .find_all()
        .map_err(|_| "No windows are available for focused targeting.".to_string())?;

    let foreground: HWND = unsafe { GetForegroundWindow() };
    let focused = windows.into_iter().find(|w| {
        w.get_native_window_handle().ok().map(|h| h.into()) == Some(foreground)
    }).ok_or_else(|| "The focused window could not be found.".to_string())?;

    Ok((Target::Focused, focused))
}

fn resolve_target(
    automation: &UIAutomation,
    requested: Option<&str>,
) -> Result<(Target, UIElement), String> {
    log(&format!("resolve_target requested={:?}", requested));
    match requested {
        Some("claude") => claude_window(automation).map(|window| (Target::Claude, window)),
        Some("codex") => codex_window(automation).map(|window| (Target::Codex, window)),
        Some("chatgpt") => chatgpt_window(automation).map(|window| (Target::ChatGpt, window)),
        Some("antigravity") => antigravity_window(automation).map(|window| (Target::Antigravity, window)),
        Some("current") => current_window(automation),
        Some("focused") => focused_window(automation),
        _ => {
            if let Ok(window) = claude_window(automation) {
                return Ok((Target::Claude, window));
            }
            if let Ok(window) = antigravity_window(automation) {
                return Ok((Target::Antigravity, window));
            }
            openai_window(automation)
                .map_err(|_| {
                    "Neither Claude, ChatGPT, Codex, nor Antigravity IDE is open.".to_string()
                })
        }
    }
}

fn prosemirror_composer(
    automation: &UIAutomation,
    target: Target,
    window: UIElement,
) -> Result<UIElement, String> {
    let expected_name = current_openai_composer_name(automation, target, &window)?;
    openai_composer_for_mode(automation, window, expected_name)
}

fn composer(
    automation: &UIAutomation,
    target: Target,
    window: UIElement,
) -> Result<UIElement, String> {
    log(&format!("composer target={:?}", target.short_name()));
    if target == Target::Codex || target == Target::ChatGpt {
        return prosemirror_composer(automation, target, window).map_err(|_| {
            format!(
                "{} is open, but its message box is not ready yet.",
                target.short_name()
            )
        });
    }
    let result = match target {
        Target::Claude => automation
            .create_matcher()
            .from(window.clone())
            .control_type(ControlType::Group)
            .match_name("Prompt")
            .depth(40)
            .timeout(0)
            .find_first(),
        Target::Focused => automation
            .create_matcher()
            .from(window.clone())
            .control_type(ControlType::Edit)
            .depth(40)
            .timeout(0)
            .find_first(),
        Target::Antigravity => {
            log("antigravity matcher: searching Edit control");
            let r = automation
                .create_matcher()
                .from(window)
                .control_type(ControlType::Edit)
                .filter_fn(Box::new(|element: &UIElement| {
                    Ok(element
                        .get_classname()
                        .map(|name| name == "prompt-input")
                        .unwrap_or(false)
                        || element
                            .get_name()
                            .map(|name| name.contains("Type a message..."))
                            .unwrap_or(false))
                }))
                .depth(40)
                .timeout(0)
                .find_first();
            if let Err(ref err) = r {
                log(&format!("antigravity matcher failed: {:?}", err));
            }
            log(&format!("antigravity matcher result: {:?}", r.is_ok()));
            r
        }
        Target::Codex | Target::ChatGpt => unreachable!(),
    };
    result.map_err(|_| {
        format!(
            "{} is open, but its message box is not ready yet.",
            target.short_name()
        )
    })
}

fn buttons_in_window(automation: &UIAutomation, window: UIElement) -> Vec<UIElement> {
    automation
        .create_matcher()
        .from(window)
        .control_type(ControlType::Button)
        .depth(40)
        .timeout(0)
        .find_all()
        .unwrap_or_default()
}

fn matching_buttons_from<'a>(
    buttons: &'a [UIElement],
    names: &[&str],
    name_match: ButtonNameMatch,
    exclude: &[&str],
) -> Vec<&'a UIElement> {
    buttons
        .iter()
        .filter(|button| {
            let name = button.get_name().unwrap_or_default();
            let is_match = button_name_matches(&name, names, name_match, exclude);
            if is_match {
                log(&format!("button matched name='{}'", name));
            }
            is_match
        })
        .collect()
}

fn matching_buttons(
    automation: &UIAutomation,
    window: UIElement,
    names: &[&str],
    name_match: ButtonNameMatch,
    exclude: &[&str],
) -> Vec<UIElement> {
    let found = buttons_in_window(automation, window);
    let matched: Vec<UIElement> = matching_buttons_from(&found, names, name_match, exclude)
        .into_iter()
        .cloned()
        .collect();
    if !matched.is_empty() {
        log(&format!(
            "matching_buttons names={:?} match={:?} exclude={:?} matched={}",
            names,
            name_match,
            exclude,
            matched.len()
        ));
    }
    matched
}

fn conversation_target_status_blocking(target: Option<String>) -> ConversationTargetStatus {
    let result = automation().and_then(|automation| {
        let (resolved, window) = resolve_target(&automation, target.as_deref())?;
        composer(&automation, resolved, window).map(|_| resolved)
    });
    match result {
        Ok(target) => ConversationTargetStatus {
            found: true,
            ready: true,
            name: target.short_name().to_string(),
            label: target.label().to_string(),
            detail: format!(
                "{} is open and its message box is ready.",
                target.short_name()
            ),
        },
        Err(detail) => ConversationTargetStatus {
            found: detail.contains(" is open"),
            ready: false,
            name: String::new(),
            label: "Claude, ChatGPT, Codex, or Antigravity IDE".to_string(),
            detail,
        },
    }
}

fn set_verified_value(
    composer: &UIElement,
    target: Target,
    draft: &str,
    timeout: std::time::Duration,
) -> Result<(), String> {
    let value_pattern = composer.get_pattern::<UIValuePattern>().map_err(|_| {
        format!(
            "The draft could not be typed into {}: no ValuePattern.",
            target.short_name()
        )
    })?;
    value_pattern.set_value(draft).map_err(|_| {
        format!("{} would not accept the draft text.", target.short_name())
    })?;

    let deadline = std::time::Instant::now() + timeout;
    loop {
        let current = value_pattern.get_value().unwrap_or_default();
        if normalized(&current) == normalized(draft) {
            log("insert_draft confirmed in place");
            return Ok(());
        }
        if std::time::Instant::now() >= deadline {
            log(&format!("insert_draft timeout; value='{}'", current));
            return if current.trim().is_empty() {
                Err(format!(
                    "The draft was handed to {} but never appeared in its message box.",
                    target.short_name()
                ))
            } else {
                Err(format!(
                    "{} accepted only part of the draft. Nothing was sent.",
                    target.short_name()
                ))
            };
        }
        std::thread::sleep(std::time::Duration::from_millis(40));
    }
}

fn insert_draft_into_window(
    automation: &UIAutomation,
    target: Target,
    window: UIElement,
    draft: &str,
) -> Result<(), String> {
    let composer = composer(automation, target, window)?;
    if target == Target::Antigravity || target == Target::Codex || target == Target::ChatGpt {
        // ValuePattern can update these composers in the background. Repeatedly
        // focusing the OpenAI editor for partial dictation steals the user's
        // window and adds hundreds of milliseconds to every speech update.
        let timeout = if target == Target::Antigravity {
            std::time::Duration::from_secs(5)
        } else {
            std::time::Duration::from_secs(1)
        };
        return set_verified_value(&composer, target, draft, timeout);
    }

    composer.set_focus().map_err(|_| {
        format!(
            "The draft could not be focused in {}.",
            target.short_name()
        )
    })?;
    std::thread::sleep(std::time::Duration::from_millis(200));
    set_verified_value(
        &composer,
        target,
        draft,
        std::time::Duration::from_secs(1),
    )
}

fn insert_conversation_draft_blocking(draft: String, target: Option<String>) -> Result<(), String> {
    log(&format!("insert_draft start len={}", draft.len()));
    let draft = draft.trim();
    if draft.is_empty() {
        return Err("Say or type something first.".to_string());
    }
    let automation = automation()?;
    let (target, window) = resolve_target(&automation, target.as_deref())?;
    insert_draft_into_window(&automation, target, window, draft)
}

// Contenteditable boxes hand line breaks back as \r\n and may pad the ends,
// so the draft and the read-back cannot be compared byte for byte.
fn normalized(text: &str) -> String {
    text.replace("\r\n", "\n").trim().to_string()
}

fn clear_conversation_draft_blocking(target: Option<String>) -> Result<(), String> {
    let automation = automation()?;
    let (target, window) = resolve_target(&automation, target.as_deref())?;
    let composer = composer(&automation, target, window)?;
    if target == Target::Antigravity || target == Target::Codex || target == Target::ChatGpt {
        // Clearing through the keyboard needs focus, and focus drags the
        // window forward; writing an empty value does not. The OpenAI
        // ProseMirror editor also exposes a reliable ValuePattern.
        return composer
            .get_pattern::<UIValuePattern>()
            .and_then(|pattern| pattern.set_value(""))
            .map_err(|_| {
                format!(
                    "The unsent {} message could not be cleared.",
                    target.short_name()
                )
            });
    }
    composer.send_keys("{ctrl}a{backspace}", 0).map_err(|_| {
        format!(
            "The unsent {} message could not be cleared.",
            target.short_name()
        )
    })
}

fn send_conversation_message_blocking(draft: String, target: Option<String>) -> Result<(), String> {
    log("send_message start");
    let draft = draft.trim();
    if draft.is_empty() {
        return Err("Say or type something first.".to_string());
    }
    let automation = automation()?;
    let (target, window) = resolve_target(&automation, target.as_deref())?;
    insert_draft_into_window(&automation, target, window.clone(), draft)?;

    if target == Target::Codex || target == Target::ChatGpt {
        verify_same_openai_window(&automation, target, &window)?;
        let composer = composer(&automation, target, window.clone())?;
        let current = composer
            .get_pattern::<UIValuePattern>()
            .and_then(|pattern| pattern.get_value())
            .map_err(|_| {
                format!(
                    "{} could not verify the final draft. Nothing was sent.",
                    target.short_name()
                )
            })?;
        if normalized(&current) != normalized(draft) {
            return Err(format!(
                "{}'s draft changed before Send. Nothing was sent.",
                target.short_name()
            ));
        }

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            let live_buttons: Vec<UIElement> = matching_buttons(
                &automation,
                window.clone(),
                &["send"],
                ButtonNameMatch::Exact,
                &[],
            )
            .into_iter()
            .filter(|button| {
                button.is_enabled().unwrap_or(false)
                    && !button.is_offscreen().unwrap_or(true)
            })
            .collect();
            match live_buttons.as_slice() {
                [button] => {
                    return button
                        .get_pattern::<UIInvokePattern>()
                        .and_then(|pattern| pattern.invoke())
                        .map_err(|_| {
                            format!(
                                "{}'s Send button could not be clicked.",
                                target.short_name()
                            )
                        });
                }
                [] if std::time::Instant::now() < deadline => {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                [] => {
                    return Err(format!(
                        "{}'s Send button did not become ready. Nothing was sent.",
                        target.short_name()
                    ));
                }
                _ => {
                    return Err(format!(
                        "{} exposed more than one live Send button. Nothing was sent.",
                        target.short_name()
                    ));
                }
            }
        }
    }

    let composer = composer(&automation, target, window.clone())?;
    // Antigravity's Send button is pressed through accessibility, which works
    // while its window stays in the background; focusing first would drag the
    // window forward. The other targets still need keyboard focus for Enter.
    if target != Target::Antigravity {
        composer.set_focus().map_err(|_| {
            format!(
                "The draft is in {}, but Windows could not focus the input.",
                target.short_name()
            )
        })?;
        std::thread::sleep(std::time::Duration::from_millis(120));
    }
    match target {
        Target::Antigravity => {
            let send_buttons = matching_buttons(
                &automation,
                window,
                &["send"],
                ButtonNameMatch::Contains,
                &[],
            );
            let live_button = send_buttons.into_iter().find(|button| {
                button.is_enabled().unwrap_or(false)
                    && !button.is_offscreen().unwrap_or(true)
            });
            if let Some(button) = live_button {
                log(&format!(
                    "antigravity send: clicking live Send button '{}'",
                    button.get_name().unwrap_or_default()
                ));
                button.get_pattern::<UIInvokePattern>()
                    .and_then(|pattern| pattern.invoke())
                    .map_err(|_| "The Send button could not be clicked.".to_string())
            } else {
                log("antigravity send: Send button not found, falling back to Enter");
                composer.set_focus().map_err(|_| {
                    "The draft is in Antigravity, but Windows could not focus the input.".to_string()
                })?;
                std::thread::sleep(std::time::Duration::from_millis(120));
                composer.send_keys("{enter}", 0).map_err(|_| {
                    "The draft is in Antigravity, but Windows could not press Send.".to_string()
                })
            }
        }
        Target::Focused => {
            let send_buttons = matching_buttons(
                &automation,
                window.clone(),
                &["send", "submit"],
                ButtonNameMatch::Contains,
                &[],
            );
            let live_button = send_buttons.into_iter().find(|button| {
                button.is_enabled().unwrap_or(false)
                    && !button.is_offscreen().unwrap_or(true)
            });
            if let Some(button) = live_button {
                log(&format!(
                    "focused send: clicking live Send button '{}'",
                    button.get_name().unwrap_or_default()
                ));
                button.get_pattern::<UIInvokePattern>()
                    .and_then(|pattern| pattern.invoke())
                    .map_err(|_| "The Send button could not be clicked.".to_string())
            } else {
                composer.send_keys("{enter}", 0).map_err(|_| {
                    format!(
                        "The draft is in {}, but Windows could not press Send.",
                        target.short_name()
                    )
                })
            }
        }
        Target::Claude => composer.send_keys("{enter}", 0).map_err(|_| {
            format!(
                "The draft is in {}, but Windows could not press Send.",
                target.short_name()
            )
        }),
        Target::Codex | Target::ChatGpt => unreachable!(),
    }
}

fn conversation_response_state_blocking(
    target: Option<String>,
) -> Result<ConversationResponseState, String> {
    log(&format!("response_state target={:?}", target));
    let automation = automation()?;
    let (target, window) = resolve_target(&automation, target.as_deref())?;
    let buttons = buttons_in_window(&automation, window);
    let busy = !matching_buttons_from(
        &buttons,
        target.stop_button_names(),
        target.stop_button_match(),
        &[],
    )
    .is_empty();
    let completed_response_count = matching_buttons_from(
        &buttons,
        target.copy_button_names(),
        target.copy_button_match(),
        &["code"],
    )
    .len();
    Ok(ConversationResponseState {
        busy,
        has_completed_response: completed_response_count > 0,
        completed_response_count,
    })
}

fn conversation_is_foreground_blocking(target: Option<String>) -> Result<bool, String> {
    let automation = automation()?;
    let (target, window) = resolve_target(&automation, target.as_deref())?;
    let handle: HWND = window
        .get_native_window_handle()
        .map_err(|_| format!("{}'s Windows handle is unavailable.", target.short_name()))?
        .into();
    Ok(unsafe { GetForegroundWindow() } == handle)
}

fn copy_latest_conversation_response_blocking(target: Option<String>) -> Result<String, String> {
    log(&format!("copy_response target={:?}", target));
    let automation = automation()?;
    let (target, window) = resolve_target(&automation, target.as_deref())?;
    let window_left = window
        .get_bounding_rectangle()
        .ok()
        .map(|rect| (rect.get_left(), rect.get_width()));
    let copy_buttons = matching_buttons(
        &automation,
        window,
        target.copy_button_names(),
        target.copy_button_match(),
        &["code"],
    );
    // The author's own messages sit to the right, the assistant's to the left.
    // Reading position is the only reliable way to tell them apart: comparing
    // the copied text against what was just sent fails the moment the window
    // renders it back with different punctuation or spacing, and then the app
    // reads his own words to him as though they were the answer.
    let assistant_side: Vec<&UIElement> = window_left
        .map(|(left, width)| {
            let midpoint = left + width / 2;
            copy_buttons
                .iter()
                .filter(|button| {
                    button
                        .get_bounding_rectangle()
                        .map(|rect| rect.get_left() < midpoint)
                        .unwrap_or(true)
                })
                .collect()
        })
        // No window bounds means no way to judge sides; better every button
        // than none, since the old behaviour at least usually worked.
        .unwrap_or_else(|| copy_buttons.iter().collect());
    let copy = assistant_side.last().copied().ok_or_else(|| {
        format!(
            "No completed {} response is available yet.",
            target.short_name()
        )
    })?;
    copy.get_pattern::<UIInvokePattern>()
        .and_then(|pattern| pattern.invoke())
        .map_err(|_| {
            format!(
                "The latest {} response could not be copied.",
                target.short_name()
            )
        })?;
    std::thread::sleep(std::time::Duration::from_millis(150));
    let clipboard =
        Clipboard::open().map_err(|_| "Windows could not open the clipboard.".to_string())?;
    let text = clipboard
        .get_text()
        .map_err(|_| "The copied response could not be read.".to_string())?;
    if text.trim().is_empty() {
        Err(format!(
            "The copied {} response was empty.",
            target.short_name()
        ))
    } else {
        Ok(text)
    }
}

/// The reply as it stands right now, mid-flight.
///
/// Measured against the real app rather than guessed at: while an answer
/// arrives, the number of text elements climbs (46 to 102 across one reply)
/// and then collapses once it finishes. Claude adds many small elements one
/// after another — it does not grow a single one — so the reply is read by
/// gathering every assistant-side element in order, not by watching one box
/// get longer.
///
/// Only the newest run is returned. Everything above it is the rest of the
/// conversation, which was read long ago.
fn streaming_reply_blocking(target: Option<String>) -> Result<String, String> {
    let automation = automation()?;
    let (target, window) = resolve_target(&automation, target.as_deref())?;
    // The OpenAI shell exposes sidebar/history text in the same accessibility
    // tree as the active answer. Until the reply container is reliably scoped,
    // returning no partial text is safer than reading navigation or old turns.
    // Final replies still use the exact assistant "Copy" button.
    if target == Target::Codex || target == Target::ChatGpt {
        return Ok(String::new());
    }
    let bounds = window
        .get_bounding_rectangle()
        .map_err(|_| "The window's position could not be read.".to_string())?;
    let midpoint = bounds.get_left() + bounds.get_width() / 2;

    let found = automation
        .create_matcher()
        .from(window)
        .control_type(ControlType::Text)
        .depth(40)
        .timeout(0)
        .find_all()
        .unwrap_or_default();

    // Reading order is top to bottom, then left to right — the order the eye
    // takes them in, which is the order they were written in.
    let mut pieces: Vec<(i32, i32, String)> = found
        .iter()
        .filter_map(|element| {
            let name = element.get_name().ok()?;
            let text = name.trim();
            if text.is_empty() {
                return None;
            }
            let rect = element.get_bounding_rectangle().ok()?;
            // The author's own messages sit to the right. Reading those aloud
            // as though they were the answer is the exact failure this guards.
            if rect.get_left() >= midpoint {
                return None;
            }
            Some((rect.get_top(), rect.get_left(), text.to_string()))
        })
        .collect();
    pieces.sort_by_key(|(top, left, _)| (*top, *left));

    Ok(pieces
        .into_iter()
        .map(|(_, _, text)| text)
        .collect::<Vec<_>>()
        .join(" "))
}

#[tauri::command]
pub async fn streaming_reply(target: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || streaming_reply_blocking(target))
        .await
        .map_err(|_| background_error())?
}

fn background_error() -> String {
    "Windows accessibility stopped unexpectedly. Please try again.".to_string()
}

// Where the two reading checks are handed over. Deliberately beside the
// project folders rather than inside one: this is a note about the program,
// not about the book, and filing it under a project would put it in the
// sync queue.
fn reading_check_path() -> Result<std::path::PathBuf, String> {
    let profile = std::env::var_os("USERPROFILE")
        .map(std::path::PathBuf::from)
        .ok_or_else(|| "Windows could not locate your user folder.".to_string())?;
    Ok(profile
        .join("Documents")
        .join("MaggotClaw Games")
        .join("Reading Check.txt"))
}

#[tauri::command]
pub fn save_reading_check(first: String, second: String) -> Result<String, String> {
    let path = reading_check_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|_| "That folder could not be created.".to_string())?;
    }
    let section = |label: &str, body: &str| {
        if body.trim().is_empty() {
            format!("== {label} ==\n(not taken)\n\n")
        } else {
            format!("== {label} ==\n{}\n\n", body.trim())
        }
    };
    let text = format!(
        "MaggotClaw Games — Reading Check\n\n{}{}",
        section("First Look", &first),
        section("Second Look", &second)
    );
    std::fs::write(&path, text)
        .map_err(|_| "That file could not be written. Nothing was changed.".to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn conversation_target_status(target: Option<String>) -> ConversationTargetStatus {
    tauri::async_runtime::spawn_blocking(move || conversation_target_status_blocking(target))
        .await
        .unwrap_or_else(|_| ConversationTargetStatus {
            found: false,
            ready: false,
            name: String::new(),
            label: "Claude, ChatGPT, or Codex".to_string(),
            detail: background_error(),
        })
}

#[tauri::command]
pub async fn insert_conversation_draft(
    draft: String,
    target: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || insert_conversation_draft_blocking(draft, target))
        .await
        .map_err(|_| background_error())?
}

#[tauri::command]
pub async fn clear_conversation_draft(target: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || clear_conversation_draft_blocking(target))
        .await
        .map_err(|_| background_error())?
}

#[tauri::command]
pub async fn send_conversation_message(
    draft: String,
    target: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || send_conversation_message_blocking(draft, target))
        .await
        .map_err(|_| background_error())?
}

#[tauri::command]
pub async fn conversation_response_state(
    target: Option<String>,
) -> Result<ConversationResponseState, String> {
    tauri::async_runtime::spawn_blocking(move || conversation_response_state_blocking(target))
        .await
        .map_err(|_| background_error())?
}

#[tauri::command]
pub async fn conversation_is_foreground(target: Option<String>) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || conversation_is_foreground_blocking(target))
        .await
        .map_err(|_| background_error())?
}

#[tauri::command]
pub async fn copy_latest_conversation_response(target: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || copy_latest_conversation_response_blocking(target))
        .await
        .map_err(|_| background_error())?
}

/// Looks at what the assistant's window is actually made of, and reports it.
///
/// Reading a reply while it is still arriving means taking the text straight
/// from the window rather than waiting for a Copy button that only appears when
/// the message is finished. Whether that is possible depends on how the window
/// exposes its text, which cannot be known without looking at a real one —
/// guessing would mean an app that quietly reads the wrong thing.
///
/// Read-only. It clicks nothing and changes nothing.
#[tauri::command]
pub async fn inspect_conversation_text(target: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_conversation_text_blocking(target))
        .await
        .map_err(|_| background_error())?
}

fn inspect_conversation_text_blocking(target: Option<String>) -> Result<String, String> {
    let automation = automation()?;
    let (target, window) = resolve_target(&automation, target.as_deref())?;
    let bounds = window
        .get_bounding_rectangle()
        .map_err(|_| "The window's position could not be read.".to_string())?;
    let midpoint = bounds.get_left() + bounds.get_width() / 2;

    let mut report = format!(
        "{} window — {} wide, midpoint at {}\n\n",
        target.short_name(),
        bounds.get_width(),
        midpoint
    );

    for (label, control) in [
        ("Text", ControlType::Text),
        ("Document", ControlType::Document),
        ("Group", ControlType::Group),
        ("Edit", ControlType::Edit),
    ] {
        let found = automation
            .create_matcher()
            .from(window.clone())
            .control_type(control)
            .depth(40)
            .timeout(0)
            .find_all()
            .unwrap_or_default();
        // Only elements carrying real prose are interesting; a window is full
        // of empty containers and one-word labels.
        let mut carrying: Vec<(i32, usize, String)> = found
            .iter()
            .filter_map(|element| {
                let name = element.get_name().ok()?;
                let trimmed = name.trim();
                if trimmed.len() < 40 {
                    return None;
                }
                let left = element.get_bounding_rectangle().ok()?.get_left();
                Some((left, trimmed.chars().count(), trimmed.chars().take(70).collect()))
            })
            .collect();
        carrying.sort_by_key(|(left, _, _)| *left);
        report.push_str(&format!(
            "{label}: {} found, {} carrying text\n",
            found.len(),
            carrying.len()
        ));
        for (left, length, sample) in carrying.iter().take(6) {
            let side = if *left < midpoint { "LEFT (assistant)" } else { "RIGHT (yours)" };
            report.push_str(&format!("   x={left:<6} {length:>6} chars  {side}  {sample}…\n"));
        }
        report.push('\n');
    }
    Ok(report)
}

fn debug_list_windows_blocking() -> Result<Vec<String>, String> {
    let automation = automation()?;
    let windows = automation
        .create_matcher()
        .control_type(ControlType::Window)
        .depth(3)
        .timeout(0)
        .find_all()
        .map_err(|_| "Could not enumerate windows.".to_string())?;

    let mut lines = vec!["=== TOP-LEVEL WINDOWS ===".to_string()];
    for window in windows.iter().take(80) {
        let name = window.get_name().unwrap_or_default();
        let class = window.get_classname().unwrap_or_default();
        let exe = window_executable(window)
            .map(|p| {
                let lower = p.to_lowercase();
                if let Some(idx) = lower.rfind('\\') {
                    p[(idx + 1)..].to_string()
                } else {
                    p
                }
            })
            .unwrap_or_default();
        lines.push(format!("{name}\tclass={class}\texe={exe}"));
    }
    lines.push(format!("{} windows found", windows.len()));
    Ok(lines)
}

fn debug_window_tree_blocking(partial_title: String) -> Result<Vec<String>, String> {
    let automation = automation()?;
    let lower_title = partial_title.to_lowercase();

    let windows = automation
        .create_matcher()
        .control_type(ControlType::Window)
        .depth(3)
        .timeout(0)
        .find_all()
        .map_err(|_| "Could not enumerate windows.".to_string())?;

    let target = windows.iter().find(|w| {
        w.get_name()
            .map(|n| n.to_lowercase().contains(&lower_title))
            .unwrap_or(false)
    }).ok_or_else(|| format!("No window found matching: {partial_title}"))?;

    let mut lines = vec![
        format!("=== WINDOW: {} ===", target.get_name().unwrap_or_default()),
        format!("class: {}", target.get_classname().unwrap_or_default()),
        format!("exe: {}", window_executable(target).unwrap_or_default()),
        "".to_string(),
    ];

    fn walk(prefix: &str, element: &UIElement, lines: &mut Vec<String>, depth: usize) {
        if depth > 5 { return; }
        let name = element.get_name().unwrap_or_default();
        let class = element.get_classname().unwrap_or_default();
        let ctype = format!("{:?}", element.get_control_type().unwrap_or(ControlType::Text));
        lines.push(format!("{prefix}{ctype} | {class} | {name}"));
    }

    walk("", target, &mut lines, 0);
    Ok(lines)
}

fn debug_find_input_blocking(partial_title: String) -> Result<Vec<String>, String> {
    let automation = automation()?;
    let lower_title = partial_title.to_lowercase();

    let windows = automation
        .create_matcher()
        .control_type(ControlType::Window)
        .depth(3)
        .timeout(0)
        .find_all()
        .map_err(|_| "Could not enumerate windows.".to_string())?;

    let target = windows.iter().find(|w| {
        w.get_name()
            .map(|n| n.to_lowercase().contains(&lower_title))
            .unwrap_or(false)
    }).ok_or_else(|| format!("No window found matching: {partial_title}"))?;

    let mut lines = vec![
        format!("=== INPUT SEARCH: {} ===", target.get_name().unwrap_or_default()),
        "".to_string(),
    ];

    for (label, control) in [
        ("Edit", ControlType::Edit),
        ("Document", ControlType::Document),
        ("Group", ControlType::Group),
        ("Custom", ControlType::Custom),
    ] {
        let found = automation
            .create_matcher()
            .from(target.clone())
            .control_type(control)
            .depth(40)
            .timeout(0)
            .find_all()
            .unwrap_or_default();
        lines.push(format!("{label}: {} found", found.len()));
        for el in found.iter().take(10) {
            let name = el.get_name().unwrap_or_default();
            let class = el.get_classname().unwrap_or_default();
            lines.push(format!("   name=\"{name}\" class={class}"));
        }
    }
    Ok(lines)
}

fn debug_find_buttons_blocking(
    partial_title: String,
    name_contains: String,
) -> Result<Vec<String>, String> {
    let automation = automation()?;
    let lower_title = partial_title.to_lowercase();
    let lower_name = name_contains.to_lowercase();

    let windows = automation
        .create_matcher()
        .control_type(ControlType::Window)
        .depth(3)
        .timeout(0)
        .find_all()
        .map_err(|_| "Could not enumerate windows.".to_string())?;

    let target = windows.iter().find(|w| {
        w.get_name()
            .map(|n| n.to_lowercase().contains(&lower_title))
            .unwrap_or(false)
    }).ok_or_else(|| format!("No window found matching: {partial_title}"))?;

    let mut lines = vec![
        format!("=== BUTTON SEARCH: {} (containing \"{}\") ===", target.get_name().unwrap_or_default(), name_contains),
        "".to_string(),
    ];

    let found = automation
        .create_matcher()
        .from(target.clone())
        .control_type(ControlType::Button)
        .depth(40)
        .timeout(0)
        .find_all()
        .unwrap_or_default();

    lines.push(format!("{} buttons found", found.len()));
    for el in found.iter() {
        let name = el.get_name().unwrap_or_default();
        if name.to_lowercase().contains(&lower_name) {
            let class = el.get_classname().unwrap_or_default();
            let rect = el.get_bounding_rectangle().ok();
            let pos = rect.map(|r| format!("x={} y={}", r.get_left(), r.get_top())).unwrap_or_default();
            lines.push(format!("   MATCH name=\"{name}\" class={class} {pos}"));
        }
    }
    Ok(lines)
}

#[tauri::command]
pub async fn debug_list_windows() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(debug_list_windows_blocking)
        .await
        .map_err(|_| "Background task failed.".to_string())?
}

#[tauri::command]
pub async fn debug_window_tree(partial_title: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || debug_window_tree_blocking(partial_title))
        .await
        .map_err(|_| "Background task failed.".to_string())?
}

#[tauri::command]
pub async fn debug_find_input(partial_title: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || debug_find_input_blocking(partial_title))
        .await
        .map_err(|_| "Background task failed.".to_string())?
}

#[tauri::command]
pub async fn debug_find_buttons(
    partial_title: String,
    name_contains: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || debug_find_buttons_blocking(partial_title, name_contains))
        .await
        .map_err(|_| "Background task failed.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openai_modes_require_exact_live_labels() {
        assert_eq!(
            openai_mode_from_label("Switch mode, current mode: Codex"),
            Some(OpenAiMode::Codex)
        );
        assert_eq!(
            openai_mode_from_label("Switch mode, current mode: ChatGPT"),
            Some(OpenAiMode::ChatGpt)
        );
        assert_eq!(
            openai_mode_from_label("Switch mode, current mode: ChatGPT Work"),
            Some(OpenAiMode::ChatGptWork)
        );
        assert_eq!(openai_mode_from_label("Codex"), None);
        assert_eq!(openai_mode_from_label("Switch mode, current mode: Unknown"), None);
    }

    #[test]
    fn openai_mode_rejects_unknown_or_conflicting_markers() {
        assert_eq!(unique_openai_mode(["unrelated"]), None);
        assert_eq!(
            unique_openai_mode([
                "Switch mode, current mode: Codex",
                "Switch mode, current mode: ChatGPT",
            ]),
            None
        );
        assert_eq!(
            unique_openai_mode([
                "Switch mode, current mode: Codex",
                "Switch mode, current mode: Codex",
            ]),
            Some(OpenAiMode::Codex)
        );
    }

    #[test]
    fn openai_button_names_match_exactly() {
        assert!(button_name_matches(
            "Copy",
            &["copy"],
            ButtonNameMatch::Exact,
            &["code"]
        ));
        assert!(!button_name_matches(
            "Copy message",
            &["copy"],
            ButtonNameMatch::Exact,
            &["code"]
        ));
        assert!(!button_name_matches(
            "Copy code",
            &["copy"],
            ButtonNameMatch::Exact,
            &["code"]
        ));
        assert!(button_name_matches(
            "Stop",
            &["stop"],
            ButtonNameMatch::Exact,
            &[]
        ));
        assert!(!button_name_matches(
            "Stop sharing",
            &["stop"],
            ButtonNameMatch::Exact,
            &[]
        ));
        assert!(button_name_matches(
            "Send",
            &["send"],
            ButtonNameMatch::Exact,
            &[]
        ));
    }

    #[test]
    fn prosemirror_class_requires_a_whole_token() {
        assert!(class_has_token(
            "ProseMirror ProseMirror-focused",
            "ProseMirror"
        ));
        assert!(!class_has_token("NotProseMirror", "ProseMirror"));
        assert!(!class_has_token("", "ProseMirror"));
    }

    #[test]
    fn draft_normalization_handles_contenteditable_line_endings() {
        assert_eq!(normalized("  first\r\nsecond\r\n"), "first\nsecond");
    }

    #[test]
    #[ignore = "requires the signed-in OpenAI desktop app and briefly round-trips an unsent draft"]
    fn live_openai_draft_round_trip() {
        let requested =
            std::env::var("MAGGOTCLAW_VOICE_TARGET").unwrap_or_else(|_| "codex".to_string());
        assert!(
            requested == "codex" || requested == "chatgpt",
            "MAGGOTCLAW_VOICE_TARGET must be codex or chatgpt"
        );

        let automation = automation().expect("Windows accessibility should start");
        let visible_windows = automation
            .create_matcher()
            .control_type(ControlType::Window)
            .depth(3)
            .timeout(0)
            .find_all()
            .unwrap_or_default();
        for window in &visible_windows {
            let name = window.get_name().unwrap_or_default();
            if name.contains("ChatGPT") {
                println!(
                    "OpenAI candidate: name={name:?}, executable={:?}",
                    window_executable(window)
                );
            }
        }
        let (target, window) = resolve_target(&automation, Some(&requested))
            .expect("the requested OpenAI mode should be visible");
        let composer = composer(&automation, target, window.clone())
            .expect("the mode-matched composer should be ready");
        let value_pattern = composer
            .get_pattern::<UIValuePattern>()
            .expect("the composer should expose ValuePattern");
        let original = value_pattern
            .get_value()
            .expect("the existing draft should be readable");
        let probe = format!("MaggotClaw {} draft round-trip check", target.short_name());
        let initial_buttons = buttons_in_window(&automation, window.clone());
        let initially_busy = !matching_buttons_from(
            &initial_buttons,
            &["stop"],
            ButtonNameMatch::Exact,
            &[],
        )
        .is_empty();
        let should_round_trip = original.trim().is_empty() && !initially_busy;
        let probe_result = (|| -> Result<(usize, usize, usize), String> {
            if should_round_trip {
                set_verified_value(
                    &composer,
                    target,
                    &probe,
                    std::time::Duration::from_secs(1),
                )?;
            } else if !original.trim().is_empty() {
                println!(
                    "{} already has an unsent draft ({} characters); preserving it unchanged",
                    target.short_name(),
                    original.chars().count()
                );
            } else {
                println!(
                    "{} is currently answering; leaving its composer unchanged",
                    target.short_name()
                );
            }
            let buttons = buttons_in_window(&automation, window);
            let sends = matching_buttons_from(
                &buttons,
                &["send"],
                ButtonNameMatch::Exact,
                &[],
            )
            .into_iter()
            .filter(|button| {
                button.is_enabled().unwrap_or(false)
                    && !button.is_offscreen().unwrap_or(true)
            })
            .count();
            let stops = matching_buttons_from(
                &buttons,
                &["stop"],
                ButtonNameMatch::Exact,
                &[],
            )
            .len();
            let copies = matching_buttons_from(
                &buttons,
                &["copy"],
                ButtonNameMatch::Exact,
                &["code"],
            )
            .len();
            println!(
                "{} controls: exact Send={}, Stop={}, assistant Copy={}",
                target.short_name(),
                sends,
                stops,
                copies
            );
            Ok((sends, stops, copies))
        })();

        if should_round_trip {
            value_pattern
                .set_value(&original)
                .expect("the original empty draft should be restored");
        }
        assert_eq!(
            normalized(
                &value_pattern
                    .get_value()
                    .expect("the restored draft should be readable")
            ),
            normalized(&original),
            "the draft must be restored after the probe"
        );

        let (sends, stops, copies) = probe_result.expect("the draft round-trip should succeed");
        assert!(sends <= 1, "more than one live exact Send is ambiguous");
        assert!(stops <= 1, "more than one exact Stop is ambiguous");
        assert!(
            sends == 0 || stops == 0,
            "Send and Stop must not both be active"
        );
        if should_round_trip {
            assert_eq!(sends, 1, "the verified draft should enable exact Send");
            assert_eq!(stops, 0, "an idle composer must not expose exact Stop");
        }
        println!(
            "{} probe passed: exact Send={}, Stop={}, assistant Copy={}",
            target.short_name(),
            sends,
            stops,
            copies
        );
    }
}
