add_library(factory_engine STATIC rng.cpp recorder.cpp compile.cpp blocks.cpp)
add_library(factory::engine ALIAS factory_engine)
set_target_properties(factory_engine PROPERTIES EXPORT_NAME engine)
target_include_directories(factory_engine PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/..>)
target_link_libraries(factory_engine PUBLIC factory_model factory_kernel)
