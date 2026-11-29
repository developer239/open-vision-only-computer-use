#pragma once

#include <expected>
#include <filesystem>
#include <string>
#include <vector>

// What the engine does differently when it runs as the installed app, started
// with no arguments from the Finder or the Start menu: there is no terminal to
// print to or to give the server's path.
namespace computer_use {

// The server CLI, installed next to the engine, as a UTF-8 path.
std::expected<std::string, std::string> installedServer();

// Sends everything the engine and the processes it starts print to stderr to a
// fresh engine.log in the folder the TypeScript side keeps its temporary files
// in (TEMP_DIRECTORY in app/shared/config.ts). Returns the log's path.
std::expected<std::filesystem::path, std::string> logToFile();

// Asks the system for every permission Vision still lacks and returns their
// names. Windows asks for none.
std::vector<std::string> requestPermissions();

// Tells the user the app stopped and why, in a message box.
void showStopped(const std::string& reason);

// The reason for showStopped: the last lines of the log and where it is.
std::string logEnding(const std::filesystem::path& log);

}  // namespace computer_use
