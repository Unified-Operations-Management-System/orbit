cmake_minimum_required(VERSION 3.20)
project(factory_core VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# Tests default ON (standalone ctest flow). Embedders may pass
# -DFACTORY_BUILD_TESTS=OFF to skip them. Orbit's services/sim passes
# -DSIM_BUILD_TESTS=ON when embedding this tree; accept that spelling
# as an alias when FACTORY_BUILD_TESTS is not explicitly set.
if(NOT DEFINED FACTORY_BUILD_TESTS AND DEFINED SIM_BUILD_TESTS)
    set(FACTORY_BUILD_TESTS ${SIM_BUILD_TESTS})
endif()
option(FACTORY_BUILD_TESTS "Build tests" ON)

add_subdirectory(src)
add_subdirectory(cli)
if(FACTORY_BUILD_TESTS)
    enable_testing()
endif()
add_subdirectory(bench)
if(FACTORY_BUILD_TESTS)
    add_subdirectory(tests)
endif()

include(GNUInstallDirs)
include(CMakePackageConfigHelpers)

install(TARGETS factory_model factory_kernel factory_engine factory_core
        factory_cli_arguments
        EXPORT factory-targets
        ARCHIVE DESTINATION ${CMAKE_INSTALL_LIBDIR}
        LIBRARY DESTINATION ${CMAKE_INSTALL_LIBDIR})
install(TARGETS factory_cli
        EXPORT factory-targets
        RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR})

install(EXPORT factory-targets
        FILE factory-targets.cmake
        NAMESPACE factory::
        DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/factory)

install(DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/include/
        DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})

file(WRITE ${CMAKE_CURRENT_BINARY_DIR}/factory-config.cmake.in
"@PACKAGE_INIT@

include(\"\${CMAKE_CURRENT_LIST_DIR}/factory-targets.cmake\")

check_required_components(factory)
")
configure_package_config_file(
    ${CMAKE_CURRENT_BINARY_DIR}/factory-config.cmake.in
    ${CMAKE_CURRENT_BINARY_DIR}/factory-config.cmake
    INSTALL_DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/factory)
write_basic_package_version_file(
    ${CMAKE_CURRENT_BINARY_DIR}/factory-config-version.cmake
    VERSION ${PROJECT_VERSION}
    COMPATIBILITY SameMajorVersion)
install(FILES
    ${CMAKE_CURRENT_BINARY_DIR}/factory-config.cmake
    ${CMAKE_CURRENT_BINARY_DIR}/factory-config-version.cmake
    DESTINATION ${CMAKE_INSTALL_LIBDIR}/cmake/factory)
