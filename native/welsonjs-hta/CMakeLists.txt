cmake_minimum_required(VERSION 3.15)
project(welsonjs_hta LANGUAGES CXX RC)

if(NOT WIN32)
  message(FATAL_ERROR "The WelsonJS YAWW app is available only on Windows.")
endif()

include(ExternalProject)

set(CMAKE_RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")

# A folder with ChakraCore.lib and ChakraCore.dll for this architecture, such as the
# native/chakracore build that CI restores into artifacts\chakracore\<arch>. Passed to
# every viewer build; empty keeps yaww's own prebuilt download.
set(WEBVIEW_CHAKRACORE_PREBUILT_DIR "" CACHE PATH
  "Directory containing prebuilt ChakraCore.lib and ChakraCore.dll")

add_executable(welsonjs-hta WIN32 dispatcher.cpp welsonjs_hta.rc)
set_target_properties(welsonjs-hta PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_RUNTIME_OUTPUT_DIRECTORY}")
target_compile_features(welsonjs-hta PRIVATE cxx_std_17)
target_compile_definitions(welsonjs-hta PRIVATE
  UNICODE _UNICODE _SILENCE_EXPERIMENTAL_COROUTINE_DEPRECATION_WARNINGS)
target_link_libraries(welsonjs-hta PRIVATE comdlg32 shell32 windowsapp)

foreach(backend IN ITEMS webview2 edgehtml mshtml)
  ExternalProject_Add(welsonjs_hta_${backend}
    SOURCE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/${backend}"
    BINARY_DIR "${CMAKE_CURRENT_BINARY_DIR}/build-${backend}"
    CMAKE_GENERATOR "${CMAKE_GENERATOR}"
    CMAKE_GENERATOR_PLATFORM "${CMAKE_GENERATOR_PLATFORM}"
    CMAKE_GENERATOR_INSTANCE "${CMAKE_GENERATOR_INSTANCE}"
    CMAKE_ARGS
      "-DWELSONJS_HTA_RUNTIME_OUTPUT_DIRECTORY:PATH=${CMAKE_RUNTIME_OUTPUT_DIRECTORY}"
      "-DCMAKE_BUILD_TYPE:STRING=${CMAKE_BUILD_TYPE}"
      "-DWEBVIEW_CHAKRACORE_PREBUILT_DIR:PATH=${WEBVIEW_CHAKRACORE_PREBUILT_DIR}"
    BUILD_COMMAND ${CMAKE_COMMAND} --build <BINARY_DIR> --config $<CONFIG>
    INSTALL_COMMAND ""
  )
  add_dependencies(welsonjs-hta welsonjs_hta_${backend})
endforeach()
