#if os(iOS)
import UIKit

final class TranscriptStackLayout: UICollectionViewLayout {
    var rising: Set<IndexPath> = []
    var rows: () -> [String] = { [] }
    var held: HeldRow?
    private(set) var stack = TranscriptStack()

    private var visibleTop: CGFloat {
        guard let collectionView else { return 0 }
        return collectionView.contentOffset.y + collectionView.adjustedContentInset.top
    }

    override var collectionViewContentSize: CGSize {
        CGSize(width: collectionView?.bounds.width ?? 0, height: stack.contentHeight)
    }

    override func prepare() {
        super.prepare()
        stack.arrange(rows(), width: collectionView?.bounds.width ?? 0)
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        guard stack.frames.indices.contains(indexPath.item) else { return nil }
        let attributes = UICollectionViewLayoutAttributes(forCellWith: indexPath)
        attributes.frame = stack.frames[indexPath.item]
        return attributes
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        stack.indices(in: rect).compactMap { layoutAttributesForItem(at: IndexPath(item: $0, section: 0)) }
    }

    override func targetContentOffset(forProposedContentOffset proposedContentOffset: CGPoint) -> CGPoint {
        guard let held, let offset = stack.offset(holding: held) else {
            return super.targetContentOffset(forProposedContentOffset: proposedContentOffset)
        }
        return CGPoint(x: proposedContentOffset.x, y: offset)
    }

    override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
        newBounds.width != collectionView?.bounds.width
    }

    override func shouldInvalidateLayout(forPreferredLayoutAttributes preferredAttributes: UICollectionViewLayoutAttributes, withOriginalAttributes originalAttributes: UICollectionViewLayoutAttributes) -> Bool {
        guard let id = row(at: preferredAttributes.indexPath) else { return false }
        return stack.differs(preferredAttributes.size.height, from: id)
    }

    override func invalidationContext(forPreferredLayoutAttributes preferredAttributes: UICollectionViewLayoutAttributes, withOriginalAttributes originalAttributes: UICollectionViewLayoutAttributes) -> UICollectionViewLayoutInvalidationContext {
        let context = super.invalidationContext(forPreferredLayoutAttributes: preferredAttributes, withOriginalAttributes: originalAttributes)
        if let id = row(at: preferredAttributes.indexPath) {
            context.contentOffsetAdjustment.y += stack.measured(preferredAttributes.size.height, of: id, visibleTop: visibleTop)
        }
        return context
    }

    func use(_ height: CGFloat, for id: String) -> Bool {
        guard stack.differs(height, from: id) else { return false }
        let context = UICollectionViewLayoutInvalidationContext()
        context.contentOffsetAdjustment.y = stack.measured(height, of: id, visibleTop: visibleTop)
        invalidateLayout(with: context)
        return true
    }

    func doubtAll() {
        stack.doubtAll()
    }

    private func row(at path: IndexPath) -> String? {
        stack.order.indices.contains(path.item) ? stack.order[path.item] : nil
    }

    override func initialLayoutAttributesForAppearingItem(at itemIndexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        guard rising.contains(itemIndexPath), let attributes = layoutAttributesForItem(at: itemIndexPath) else {
            return super.initialLayoutAttributesForAppearingItem(at: itemIndexPath)
        }
        attributes.transform = CGAffineTransform(translationX: 0, y: attributes.size.height)
        return attributes
    }

    override func finalizeCollectionViewUpdates() {
        super.finalizeCollectionViewUpdates()
        rising = []
    }
}
#endif
