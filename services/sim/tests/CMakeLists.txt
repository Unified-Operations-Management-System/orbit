add_executable(sim_kernel_test kernel_test.cpp)
target_link_libraries(sim_kernel_test PRIVATE sim::kernel sim_warnings)

add_test(NAME kernel_test COMMAND sim_kernel_test)
