add_library(sim_cli_arguments STATIC arguments.cpp)
target_include_directories(sim_cli_arguments PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_compile_features(sim_cli_arguments PUBLIC cxx_std_23)
target_link_libraries(sim_cli_arguments PRIVATE sim_warnings)

add_executable(sim_cli main.cpp)
set_target_properties(sim_cli PROPERTIES OUTPUT_NAME factory_cli)
target_link_libraries(sim_cli PRIVATE sim::core sim_cli_arguments sim_warnings)
