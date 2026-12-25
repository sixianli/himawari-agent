#if os(iOS) || os(macOS)
import CoreGraphics
import Foundation
import SceneKit

enum AvatarSkin {
    static let throughKey = "through"
    static let strengthKey = "strength"
    static let screenCurve = 2.2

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
        _output.color = float4(_output.color.rgb * \(strengthKey) * pow(cover, \(screenCurve - 1)), cover);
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
