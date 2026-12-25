#if os(iOS) || os(macOS)
import CoreGraphics
import Foundation
import SceneKit

enum AvatarSkin {
    static let throughKey = "through"
    static let strengthKey = "strength"

    private static let carryTint = """
    #pragma varyings
    float3 tint;
    #pragma body
    out.tint = _geometry.color.rgb;
    """

    private static func tinted(_ surface: String, on material: SCNMaterial) {
        material.shaderModifiers = [.geometry: carryTint, .surface: surface]
    }

    static func toy(roughness: Double, coat: Double, coatRoughness: Double, glow: Double) -> SCNMaterial {
        let material = AvatarScene.glaze(roughness: roughness, coat: coat, coatRoughness: coatRoughness)
        material.diffuse.contents = AvatarLook.paper.cg()
        tinted("_surface.emission.rgb += in.tint * \(glow);", on: material)
        return material
    }

    static func sunlit(roughness: Double, coat: Any, coatRoughness: Double) -> SCNMaterial {
        let material = AvatarScene.glaze(roughness: roughness, coat: 0, coatRoughness: coatRoughness)
        material.clearCoat.contents = coat
        material.diffuse.contents = AvatarLook.paper.cg()
        let sun = AvatarStage.rimSpot / (AvatarStage.rimSpot * AvatarStage.rimSpot).sum().squareRoot()
        tinted("""
        #pragma arguments
        float \(throughKey);
        #pragma body
        float behind = max(0.0, dot(-_surface.normal, float3(\(sun.x), \(sun.y), \(sun.z))));
        float nook = smoothstep(0.24, 0.92, in.tint.r);
        _surface.emission.rgb += in.tint * in.tint * \(throughKey) * (0.35 + 0.65 * behind);
        _surface.roughness = mix(1.0, _surface.roughness, nook);
        """, on: material)
        shine(0, through: material)
        return material
    }

    static func backlight(_ material: SCNMaterial) {
        material.shaderModifiers = [.fragment: """
        #pragma arguments
        float \(strengthKey);
        #pragma transparent
        #pragma body
        float cover = saturate(_output.color.a * \(strengthKey));
        float3 pure = saturate(_output.color.rgb / max(_output.color.a, 0.0001));
        float3 shown = select(1.055 * pow(pure, float3(1.0 / 2.4)) - 0.055, pure * 12.92, pure <= 0.0031308) * cover;
        float3 light = select(pow((shown + 0.055) / 1.055, float3(2.4)), shown / 12.92, shown <= 0.04045);
        _output.color = float4(light, cover);
        """]
        glow(0, from: material)
    }

    static func glow(_ strength: Double, from material: SCNMaterial) {
        material.setValue(NSNumber(value: strength), forKey: strengthKey)
    }

    static func shine(_ amount: Double, through material: SCNMaterial) {
        material.setValue(NSNumber(value: amount), forKey: throughKey)
    }
}
#endif
