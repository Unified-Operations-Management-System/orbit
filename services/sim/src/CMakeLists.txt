add_library(sim_model INTERFACE)
target_include_directories(sim_model INTERFACE
    $<BUILD_INTERFACE:${PROJECT_SOURCE_DIR}/include>
    $<BUILD_INTERFACE:${PROJECT_SOURCE_DIR}/include/factory>
    $<INSTALL_INTERFACE:include>
    $<INSTALL_INTERFACE:include/factory>)
target_compile_features(sim_model INTERFACE cxx_std_23)

add_subdirectory(kernel)
add_subdirectory(api)
add_subdirectory(cli)
