import Foundation

struct FrameMarkProject: Identifiable, Codable, Hashable {
    let id: UUID
    var name: String
    let createdAt: Date
}

@MainActor
final class ProjectStore: ObservableObject {
    @Published private(set) var projects: [FrameMarkProject]
    @Published var selectedProjectID: UUID? {
        didSet { saveSelection() }
    }

    var selectedProject: FrameMarkProject? {
        projects.first { $0.id == selectedProjectID }
    }

    private let projectsKey = "framemark.projects"
    private let selectedProjectKey = "framemark.selectedProjectID"

    init() {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        if let data = UserDefaults.standard.data(forKey: projectsKey),
           let savedProjects = try? decoder.decode([FrameMarkProject].self, from: data),
           !savedProjects.isEmpty {
            projects = savedProjects.sorted { $0.createdAt < $1.createdAt }
        } else {
            projects = [FrameMarkProject(id: UUID(), name: "默认项目", createdAt: .now)]
        }

        let savedID = UserDefaults.standard.string(forKey: selectedProjectKey).flatMap(UUID.init(uuidString:))
        selectedProjectID = projects.contains(where: { $0.id == savedID }) ? savedID : projects.first?.id
        save()
    }

    func create(name: String) {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let project = FrameMarkProject(
            id: UUID(),
            name: trimmedName.isEmpty ? "新项目" : String(trimmedName.prefix(40)),
            createdAt: .now
        )
        projects.append(project)
        selectedProjectID = project.id
        save()
    }

    func rename(_ project: FrameMarkProject, to name: String) {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty, let index = projects.firstIndex(where: { $0.id == project.id }) else { return }
        projects[index].name = String(trimmedName.prefix(40))
        save()
    }

    /// 删除项目后返回承接其生成记录的项目 ID；最后一个项目不可删除。
    func delete(_ project: FrameMarkProject) -> UUID? {
        guard projects.count > 1,
              let index = projects.firstIndex(where: { $0.id == project.id })
        else { return nil }
        projects.remove(at: index)
        let fallbackID = projects[max(0, min(index, projects.count - 1))].id
        if selectedProjectID == project.id { selectedProjectID = fallbackID }
        save()
        return fallbackID
    }

    private func save() {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(projects) else { return }
        UserDefaults.standard.set(data, forKey: projectsKey)
    }

    private func saveSelection() {
        UserDefaults.standard.set(selectedProjectID?.uuidString, forKey: selectedProjectKey)
    }
}
