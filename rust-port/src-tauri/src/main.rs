use std::fs;
use tauri::{path::BaseDirectory, AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

fn read_resource(app: &AppHandle) -> Result<String, String> {
    let path = app
        .path()
        .resolve("resources/probe.txt", BaseDirectory::Resource)
        .map_err(|error| error.to_string())?;
    let contents = fs::read_to_string(&path).map_err(|error| error.to_string())?;
    println!("bundled_resource={}: {}", path.display(), contents.trim());
    Ok(contents)
}

#[tauri::command]
fn read_bundled_resource(app: AppHandle) -> Result<String, String> {
    read_resource(&app)
}

#[tauri::command]
fn choose_folder(app: AppHandle) {
    app.dialog().file().pick_folder(|folder| match folder {
        Some(folder) => println!("folder_selection={folder:?}"),
        None => println!("folder_selection=cancelled"),
    });
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_bundled_resource,
            choose_folder
        ])
        .setup(|app| {
            read_resource(app.handle()).map_err(std::io::Error::other)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run Tauri spike");
}
