// 桌面入口：Windows/Linux 使用 main.rs，移动端通过 lib.rs 暴露的 run() 启动。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    verin_lib::run();
}
