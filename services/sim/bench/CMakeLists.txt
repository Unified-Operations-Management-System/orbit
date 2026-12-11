add_executable(factory_bench main.cpp)
target_link_libraries(factory_bench PRIVATE factory::core factory_engine)

add_test(NAME factory_bench
         COMMAND factory_bench ${CMAKE_SOURCE_DIR}/../testdata/schematics/valid-full.json)
set_tests_properties(factory_bench PROPERTIES TIMEOUT 30)
