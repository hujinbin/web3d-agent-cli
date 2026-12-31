// 共享库入口：桌面与移动端（Android/iOS）都从这里调用 run()。
use tauri_plugin_dialog::DialogExt;

/// 选择项目目录；取消时返回 None，与前端 `chooseDirectory(): Promise<string | null>` 对应。
#[tauri::command]
fn choose_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let picked = app.dialog().file().blocking_pick_folder();
    Ok(picked.and_then(|path| path.into_path().ok()).map(|path| path.to_string_lossy().into_owned()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![choose_directory])
        .run(tauri::generate_context!())
        .expect("启动 Verin 应用失败");
}
