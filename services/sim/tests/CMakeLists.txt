add_executable(factory_engine_test engine_test.cpp)
target_link_libraries(factory_engine_test PRIVATE factory_engine)
add_test(NAME factory_engine_test COMMAND factory_engine_test)

add_executable(factory_blocks_test blocks_test.cpp)
target_link_libraries(factory_blocks_test PRIVATE factory_engine)
add_test(NAME factory_blocks_test COMMAND factory_blocks_test)

add_executable(factory_simulator_test simulator_test.cpp)
target_link_libraries(factory_simulator_test PRIVATE factory_engine factory::core)
add_test(NAME factory_simulator_test COMMAND factory_simulator_test)

add_executable(factory_compile_test compile_test.cpp)
target_link_libraries(factory_compile_test PRIVATE factory_engine factory::core)
add_test(NAME factory_compile_test COMMAND factory_compile_test)
set_tests_properties(factory_compile_test PROPERTIES ENVIRONMENT "FACTORY_TESTDATA_DIR=${CMAKE_SOURCE_DIR}/../testdata/schematics")

add_executable(factory_schematic_test schematic_test.cpp)
target_link_libraries(factory_schematic_test PRIVATE factory::core factory_cli_arguments)
add_test(NAME factory_schematic_test COMMAND factory_schematic_test)
set_tests_properties(factory_schematic_test PROPERTIES ENVIRONMENT "FACTORY_TESTDATA_DIR=${CMAKE_SOURCE_DIR}/../testdata/schematics;FACTORY_CLI_PATH=${CMAKE_BINARY_DIR}/cli/factory_cli")