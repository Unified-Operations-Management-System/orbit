add_library(factory_core STATIC simulator.cpp serialize.cpp schematic.cpp verify.cpp)
add_library(factory::core ALIAS factory_core)
set_target_properties(factory_core PROPERTIES EXPORT_NAME core)

target_link_libraries(factory_core
    PUBLIC  factory_model
    PRIVATE factory_kernel factory_engine)
