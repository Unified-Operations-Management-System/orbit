add_library(factory_cli_arguments STATIC arguments.cpp)
add_library(factory::cli_arguments ALIAS factory_cli_arguments)
set_target_properties(factory_cli_arguments PROPERTIES EXPORT_NAME cli_arguments)
target_include_directories(factory_cli_arguments PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}>)
target_compile_features(factory_cli_arguments PUBLIC cxx_std_23)

add_executable(factory_cli main.cpp)
set_target_properties(factory_cli PROPERTIES EXPORT_NAME cli)
target_link_libraries(factory_cli PRIVATE factory::core factory_engine factory_cli_arguments)
