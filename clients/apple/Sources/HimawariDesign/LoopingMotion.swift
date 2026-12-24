import SwiftUI

extension TimelineSchedule where Self == AnimationTimelineSchedule {
    public static var looping: AnimationTimelineSchedule { .animation(minimumInterval: 1.0 / 60) }
}
