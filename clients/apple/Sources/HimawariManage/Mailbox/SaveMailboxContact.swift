#if os(iOS)
import Contacts
import ContactsUI
import SwiftUI

struct SaveMailboxContactRow: View {
    let address: String
    @State private var writing = false
    @State private var refused = false
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button(M.mailboxSaveContact) {
            Task { await open() }
        }
        .accessibilityIdentifier("mailbox-save-contact")
        .sheet(isPresented: $writing) {
            NewMailboxContact(address: address) { writing = false }
                .ignoresSafeArea()
        }
        .alert(M.mailboxContactsOff, isPresented: $refused) {
            Button(M.mailboxOpenSettings) {
                if let url = URL(string: SystemSettings.appURL) { openURL(url) }
            }
            Button(M.cancel, role: .cancel) {}
        }
    }

    private func open() async {
        let allowed = switch CNContactStore.authorizationStatus(for: .contacts) {
        case .authorized, .limited: true
        case .notDetermined: (try? await CNContactStore().requestAccess(for: .contacts)) ?? false
        default: false
        }
        if allowed { writing = true } else { refused = true }
    }
}

private struct NewMailboxContact: UIViewControllerRepresentable {
    let address: String
    let finished: @MainActor () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finished: finished) }

    func makeUIViewController(context: Context) -> UINavigationController {
        let contact = CNMutableContact()
        contact.givenName = "Himawari"
        contact.emailAddresses = [CNLabeledValue(label: CNLabelOther, value: address as NSString)]
        let page = CNContactViewController(forNewContact: contact)
        page.contactStore = CNContactStore()
        page.delegate = context.coordinator
        return UINavigationController(rootViewController: page)
    }

    func updateUIViewController(_ controller: UINavigationController, context: Context) {}

    @MainActor
    final class Coordinator: NSObject, @preconcurrency CNContactViewControllerDelegate {
        private let finished: @MainActor () -> Void

        init(finished: @escaping @MainActor () -> Void) {
            self.finished = finished
        }

        func contactViewController(_ viewController: CNContactViewController, didCompleteWith contact: CNContact?) {
            finished()
        }
    }
}
#endif
