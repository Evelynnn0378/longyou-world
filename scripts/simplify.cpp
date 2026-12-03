#include "meshoptimizer.h"
#include <algorithm>
#include <cstring>
#include <vector>

struct Vertex {
    float position[3];
    signed char normal[4];
    float uv[2];
};

extern "C" size_t reduce_mesh(
    void* result_vertices, unsigned int* result_indices, size_t* index_total,
    const void* vertices, size_t vertex_count,
    const unsigned int* indices, size_t index_count,
    size_t target_triangles, float position_error, int preserve_surface, int use_uv) {
    constexpr size_t stride = sizeof(Vertex);
    static_assert(stride == 24);
    std::vector<Vertex> source(static_cast<const Vertex*>(vertices),
                               static_cast<const Vertex*>(vertices)+vertex_count);
    if (!use_uv) {
        for (auto& vertex : source) {
            vertex.uv[0] = 0.f;
            vertex.uv[1] = 0.f;
        }
    }
    std::vector<unsigned int> remap(vertex_count);
    const size_t unique = meshopt_generateVertexRemap(remap.data(), indices, index_count,
                                                      source.data(), vertex_count, stride);
    meshopt_remapVertexBuffer(source.data(), source.data(), vertex_count, stride, remap.data());
    std::vector<unsigned int> mapped(index_count);
    meshopt_remapIndexBuffer(mapped.data(), indices, index_count, remap.data());
    auto positions = source.front().position;
    size_t target = std::min(index_count, target_triangles * 3);
    size_t count = index_count;
    if (target < count && preserve_surface) {
        std::vector<float> attributes(unique*5);
        for (size_t i=0; i<unique; ++i) {
            for (size_t axis=0; axis<3; ++axis)
                attributes[5*i+axis]=float(source[i].normal[axis])/127.f;
            for (size_t axis=0; axis<2; ++axis) attributes[5*i+3+axis]=source[i].uv[axis];
        }
        const float weights[]{.004f,.004f,.004f, use_uv?.1f:0.f, use_uv?.1f:0.f};
        count = meshopt_simplifyWithAttributes(result_indices, mapped.data(), index_count,
            positions, unique, stride, attributes.data(), sizeof(float)*5, weights, 5,
            nullptr, target, position_error, meshopt_SimplifyLockBorder|meshopt_SimplifyErrorAbsolute|
            meshopt_SimplifyPrune|meshopt_SimplifyPermissive, nullptr);
    } else if (target < count) {
        count = meshopt_simplifySloppy(result_indices, mapped.data(), index_count, positions,
            unique, stride, target, position_error, nullptr);
    }
    if (count == index_count || count < 3) {
        std::copy(mapped.begin(), mapped.end(), result_indices);
        count = index_count;
    }
    meshopt_optimizeVertexCacheStrip(result_indices, result_indices, count, unique);
    *index_total = count;
    return meshopt_optimizeVertexFetch(result_vertices, result_indices, count,
        source.data(), unique, stride);
}
