add_executable(sim_schematic_test schematic_test.cpp)
target_link_libraries(sim_schematic_test PRIVATE sim::core sim_cli_arguments sim_warnings)
add_test(NAME sim_schematic_test COMMAND sim_schematic_test)
set_tests_properties(sim_schematic_test PROPERTIES ENVIRONMENT "FACTORY_TESTDATA_DIR=${PROJECT_SOURCE_DIR}/testdata/schematics")
