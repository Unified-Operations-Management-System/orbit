add_library(factory_kernel STATIC kernel.cpp)
add_library(factory::kernel ALIAS factory_kernel)
set_target_properties(factory_kernel PROPERTIES EXPORT_NAME kernel)
target_include_directories(factory_kernel PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/..>)
