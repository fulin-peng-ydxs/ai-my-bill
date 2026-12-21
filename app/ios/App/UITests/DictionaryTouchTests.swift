import XCTest
import Vision
import UIKit

/// 外部 XCUITest runner 对 Release App 执行原生触摸/键盘；不注入 JS、不替换 API。
@MainActor
final class DictionaryTouchTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.mybill.offline")
    private var sandboxAccepted = false

    override func setUpWithError() throws {
        continueAfterFailure = false
        try OwnedSimulatorTestContext.requireOwnedSimulator()
        sandboxAccepted = true
        executionTimeAllowance = 60
        if app.state != .runningForeground {
            app.launch()
            if !name.contains("test00PrepareReportApp") && !name.contains("test00PrepareDimensionReport") && !name.contains("test55StartupSnapshotRecovery") {
                activateWebContent()
                appears("记一笔", timeout: 20)
            }
        }
    }

    override func tearDownWithError() throws {
        guard sandboxAccepted else { return }
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = name
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }

    private func activateWebContent() {
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 10))
        // 本套只运行 14 Pro Max；在已核验的原页标题区域触摸一次，激活重启后 WebKit AX 内容。
        // 页面布局不变，坐标落在“记一笔”标题内，不触发表单或导航。
        web.coordinate(withNormalizedOffset: CGVector(dx: 0.10, dy: 0.085)).tap()
    }

    private func matching(_ label: String) -> XCUIElementQuery {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", label, label + " "))
    }

    // iOS 模拟器冷启动时 WebKit 的 AX 树可能尚未包含 HTML；只用截图文字作定位，
    // 实际输入仍由 XCUITest 原生触摸/键盘完成，不注入 JS、不调用业务 API。
    private func visualText(_ label: String, containing: Bool = false) -> CGRect? {
        guard let image = XCUIScreen.main.screenshot().image.cgImage else { return nil }
        let request = VNRecognizeTextRequest()
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        request.usesLanguageCorrection = false
        do { try VNImageRequestHandler(cgImage: image).perform([request]) }
        catch { return nil }
        return request.results?.first {
            guard let text = $0.topCandidates(1).first?.string else {
                return false
            }
            return containing ? text.contains(label) : text == label
        }?.boundingBox
    }

    private func tap(_ label: String) {
        var target: XCUIElement?
        var visualTarget: CGRect?
        let navigationName = ["记一笔": "记一笔", "报表": "收支报表", "明细": "收支明细", "我的": "我的"][label]
        let predicate = NSPredicate(format: "label == %@ OR label BEGINSWITH %@", label, label + " ")
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            if let navigationName {
                // 底栏 aria 名称与可见简称不同；限定链接查询，避免冷 WebKit 全树 Any 枚举。
                let links = self.app.links.matching(NSPredicate(format: "label == %@", navigationName)).allElementsBoundByIndex
                // 延续原点按器的末项优先；WebKit 可暂留上一帧同名链接，不能绑定旧首项。
                guard let link = links.last(where: {
                    let frame = $0.frame
                    return !frame.isNull && !frame.isInfinite && frame.width > 0 && frame.height > 0 &&
                        frame.intersects(self.app.frame) && $0.isHittable
                }) else { return false }
                target = link
                return true
            }
            var controls = self.app.buttons.matching(predicate).allElementsBoundByIndex
            if controls.isEmpty { controls = self.app.switches.matching(predicate).allElementsBoundByIndex }
            if controls.isEmpty { controls = self.app.links.matching(predicate).allElementsBoundByIndex }
            let candidates = controls.isEmpty ? self.matching(label).allElementsBoundByIndex : controls
            // 冷启动 WebKit 可能先返回没有有效 frame 的同名 Any 节点。
            // 先找实际控件，避免对这些占位节点读取 isHittable 时由 XCTest 直接判失败。
            let elements = candidates.filter {
                let frame = $0.frame
                return !frame.isNull && !frame.isInfinite && frame.width > 0 && frame.height > 0 && $0.isHittable
            }
            // 优先按钮/链接，避免点到同名标题或整个区域；同名确认按钮选最下层。
            target = elements.last
            if target != nil { return true }
            visualTarget = self.visualText(label)
            return visualTarget != nil && !self.app.frame.isEmpty
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed, "不能点按 \(label)")
        // 等待条件本身不产生触摸，防止谓词被重复求值时双击。
        if let target { target.tap() }
        else if let box = visualTarget {
            app.coordinate(withNormalizedOffset: CGVector(dx: box.midX, dy: 1 - box.midY)).tap()
        }
    }

    private func tapVisibleText(_ label: String, containing: Bool = false) {
        var box: CGRect?
        // HTML select 的提示值未必是 AX label；从当前画面定位，再执行原生触摸。
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            box = self.visualText(label, containing: containing)
            return box != nil
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed, "画面未显示 \(label)")
        if let box { app.coordinate(withNormalizedOffset: CGVector(dx: box.midX, dy: 1 - box.midY)).tap() }
    }

    private func appears(_ label: String, timeout: TimeInterval = 10, containing: Bool = false) {
        let predicate = NSPredicate(format: "label == %@ OR label BEGINSWITH %@", label, label + " ")
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            // 持久文字先查原生节点；截图/OCR 只作 AX 尚未就绪时的后备，避免每次识别整屏。
            self.app.staticTexts.matching(predicate).firstMatch.exists || self.matching(label).firstMatch.exists
                || self.visualText(label, containing: containing) != nil
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: timeout), .completed, "没有显示 \(label)\n\(app.debugDescription)")
    }

    private func disappears(_ element: XCUIElement) {
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 10), .completed)
    }

    private func expectValue(_ field: XCUIElement, _ value: String) {
        // 用显式新查询观测值，不由 KVC 谓词持有旧快照；超时诊断只能使用窗口内的同一观测。
        let deadline = ProcessInfo.processInfo.systemUptime + 3
        var observed = "尚未读取"
        var readSeconds: TimeInterval = 0
        let matches = NSPredicate { _, _ in
            let start = ProcessInfo.processInfo.systemUptime
            guard start < deadline else { return false }
            let actual = field.value as? String
            let end = ProcessInfo.processInfo.systemUptime
            readSeconds = end - start
            observed = actual ?? "非字符串或空值"
            return end <= deadline && actual == value
        }
        if matches.evaluate(with: nil) { return }
        let remaining = max(0, deadline - ProcessInfo.processInfo.systemUptime)
        let ready = XCTNSPredicateExpectation(predicate: matches, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: remaining), .completed,
                       "输入值未就绪：期望 \(value)，窗口内最后观测 \(observed)，查询耗时 \(readSeconds) 秒")
    }

    private func openIndex() {
        tap("我的")
        tap("选项管理")
        appears("付款方")
    }

    func test00EightOriginalEntries() {
        openIndex()
        for label in ["商品", "支出分类", "单位", "资金渠道", "购买渠道", "常用地点", "收入分类", "付款方"] {
            appears(label)
        }
        tap("关闭")
    }

    /// 通过原搜索控件建立完整键盘会话；不提交查询、不写业务数据。
    /// 字典完整组不选中；局部输入场景与收支组合显式选择。
    func test00DebugKeyboardReady() {
        // 局部入口预启动后跳过 setUp 的激活分支；空 WebView 仍需原生触摸激活。
        // 已绘制时不追加触摸，保留既有就绪窗口与 60 秒单例总预算。
        if visualText("记一笔") == nil { activateWebContent() }
        appears("记一笔", timeout: 20)
        // 来回导航均定位屏内可点按的底栏链接，避免 OCR 漏识别小字号标签。
        tap("明细")
        let notice = app.staticTexts["到期清理已延期：尚无时钟观测基线。"]
        let closeNotice = app.buttons["关闭提示"]
        if notice.exists && closeNotice.exists && closeNotice.isHittable {
            closeNotice.tap()
            print("KEYBOARD_READY_DISMISSED_CLOCK_NOTICE")
        }
        let field = app.searchFields.firstMatch
        // 原生搜索控件已暴露时直接聚焦；OCR 文本中心可能落在输入装饰区域。
        // 仅 AX 尚未提供可触摸控件时保留画面后备，不增加等待或跳过键盘断言。
        if field.waitForExistence(timeout: 3) && field.isHittable {
            // 默认点按曾未建立输入会话；显式点击输入正文中心并记录实际边界。
            print("KEYBOARD_SEARCH_FRAME \(field.frame)")
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        } else {
            tapVisibleText("搜索账目", containing: true)
        }
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 3), "搜索输入的原生键盘尚未就绪")
        completeKeyboardIntroductionIfPresent()
        // UIKit 可先暴露辅助栏，再发布按键。等到第一个真实按键出现，仍须核对完整键盘。
        let firstKey = keyboard.keys.firstMatch
        XCTAssertTrue(firstKey.exists || firstKey.waitForExistence(timeout: 3), "搜索键盘按键尚未就绪")
        XCTAssertGreaterThan(keyboard.keys.count, 0, "仅输入辅助栏不能作为完整键盘就绪")
        XCTAssertTrue(field.waitForExistence(timeout: 3), "键盘就绪后搜索控件仍不可读取")
        // 前置只负责输入会话，输入/退格/Unicode/防抖由对应业务用例验证，避免重复提交搜索。
        expectEmptySearch("键盘准备改变了搜索")
        // 冷启动时滑行输入引导可能晚于按键树出现，收起前再核对一次，不重复聚焦或输入。
        completeKeyboardIntroductionIfPresent()
        dismissNavigationSearchKeyboard()
        tap("记一笔")
        print("DEBUG_NATIVE_KEYBOARD_READY")
    }

    private func expectEmptySearch(_ message: String) {
        // 键盘切换时 WebKit 可能替换搜索节点。每轮只取一次新快照，值与占位符必须属于同一帧。
        let deadline = ProcessInfo.processInfo.systemUptime + 3
        var observed = "窗口内未取得有效快照"
        let matches = NSPredicate { _, _ in
            guard ProcessInfo.processInfo.systemUptime < deadline,
                  let snapshot = try? self.app.searchFields.firstMatch.snapshot(),
                  let value = snapshot.value as? String else { return false }
            let empty = value.isEmpty || value == snapshot.placeholderValue
            guard ProcessInfo.processInfo.systemUptime <= deadline else { return false }
            observed = value
            return empty
        }
        if matches.evaluate(with: nil) { return }
        let remaining = max(0, deadline - ProcessInfo.processInfo.systemUptime)
        let ready = XCTNSPredicateExpectation(predicate: matches, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: remaining), .completed, "\(message)：\(observed)")
    }

    private func completeKeyboardIntroductionIfPresent() {
        // 引导层下仍可能存在按键。只处理已确认的滑行输入引导，不能单凭 Continue 点按。
        let introduction = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", "Speed up your typing")).firstMatch
        let continueButton = app.buttons["Continue"]
        if introduction.exists && continueButton.exists && continueButton.isHittable {
            continueButton.tap()
            let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !introduction.exists }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 3), .completed, "首次键盘引导未关闭")
            return
        }
        // 引导可能不属于 App 的无障碍树。只点同一画面内、位于引导文案下方的按钮。
        let prompt = keyboardIntroductionOnScreen()
        guard prompt.visible || introduction.exists else { return }
        guard let button = prompt.button else {
            XCTFail("滑行输入引导缺少可确认的继续按钮")
            return
        }
        app.coordinate(withNormalizedOffset: CGVector(dx: button.midX, dy: 1 - button.midY)).tap()
        let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            !introduction.exists && !self.keyboardIntroductionOnScreen().visible
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 3), .completed, "首次键盘引导未关闭")
    }

    private func keyboardIntroductionOnScreen() -> (visible: Bool, button: CGRect?) {
        guard let image = XCUIScreen.main.screenshot().image.cgImage else {
            XCTFail("无法读取键盘画面")
            return (false, nil)
        }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .fast
        request.recognitionLanguages = ["en-US"]
        request.usesLanguageCorrection = false
        do {
            try VNImageRequestHandler(cgImage: image).perform([request])
        } catch {
            XCTFail("无法核对滑行输入引导：\(error)")
            return (false, nil)
        }
        let lines = (request.results ?? []).filter { $0.boundingBox.maxY < 0.5 }
        guard let title = lines.first(where: {
            $0.topCandidates(1).first?.string.contains("Speed up your typing") == true
        }) else { return (false, nil) }
        let button = lines.first {
            $0.topCandidates(1).first?.string == "Continue" && $0.boundingBox.maxY < title.boundingBox.minY
        }
        return (true, button?.boundingBox)
    }

    private func dismissNavigationSearchKeyboard() {
        guard app.keyboards.firstMatch.exists else { return }
        var target: CGRect?
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let screen = self.app.frame
            let button = self.app.buttons.matching(NSPredicate(format: "label IN %@", ["Done", "完成"])).firstMatch
            guard button.exists else { return false }
            let frame = button.frame
            if !frame.isNull && !frame.isInfinite && frame.width > 0 && frame.height > 0 && screen.contains(frame) {
                target = frame
                return true
            }
            return false
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 3), .completed, "键盘缺少屏内的完成按钮")
        guard let target else { return }
        // 此路径的 UIKit 按钮可有有效屏内 frame，却无法提供 AX 激活点。
        // 只点按已读取的原生按钮位置，并以键盘实际消失核验操作，不重试输入。
        let screen = app.frame
        app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
            .withOffset(CGVector(dx: target.midX - screen.minX, dy: target.midY - screen.minY)).tap()
        disappears(app.keyboards.firstMatch)
    }

    func test51IosKeyboardNavigation() {
        let original = XCUIDevice.shared.orientation
        defer { XCUIDevice.shared.orientation = original }
        // 受管脚本已把 App 置前台时，setUp 不会走 launch 分支；仍需激活冷 WebKit。
        activateWebContent()
        let heading = app.staticTexts.matching(NSPredicate(format: "label == %@", "记一笔")).firstMatch
        XCTAssertTrue(heading.exists || heading.waitForExistence(timeout: 20), "记账页标题未就绪")
        let price = app.textFields.matching(NSPredicate(format:"identifier == %@ OR label == %@","expense-unit-price","单价")).firstMatch
        for orientation in [UIDeviceOrientation.portrait,.landscapeLeft] {
            if XCUIDevice.shared.orientation != orientation { XCUIDevice.shared.orientation = orientation }
            let rotated = XCTNSPredicateExpectation(predicate:NSPredicate { _,_ in
                let size = self.app.frame.size
                guard size.width.isFinite && size.height.isFinite && size.width > 0 && size.height > 0 else { return false }
                return orientation == .portrait ? size.height > size.width : size.width > size.height
            },object:nil)
            XCTAssertEqual(XCTWaiter.wait(for:[rotated],timeout:3),.completed,"实际 App 未切换到目标方向")
            tap("明细")
            let search = app.searchFields.firstMatch
            XCTAssertTrue(search.exists || search.waitForExistence(timeout: 3))
            if orientation == .landscapeLeft { expectValue(search,"中文输入") }
            // 使用已读取的真实搜索控件；低对比度占位文字不作为输入会话的前置条件。
            search.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            XCTAssertTrue(app.keyboards.firstMatch.exists || app.keyboards.firstMatch.waitForExistence(timeout: 3))
            if orientation == .portrait {
                completeKeyboardIntroductionIfPresent()
            }
            XCTAssertGreaterThan(app.keyboards.firstMatch.keys.count, 0)
            if orientation == .portrait {
                search.typeText("中文输入")
            } else {
                // 已真实聚焦，直接消费当前原生输入会话；不二次点按或让 AX 字段重新定位光标。
                app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue,count:4))
            }
            // 完成原生预编辑后才读提交值；不重复输入，也不扩大原 3 秒精确值窗口。
            dismissNavigationSearchKeyboard()
            if orientation == .portrait {
                expectValue(search,"中文输入")
            } else {
                expectEmptySearch("横屏退格后搜索未清空")
            }
            tap("记一笔")
            if orientation == .portrait {
                replaceEntryField("expense-unit-price","单价","12.3456")
            } else {
                // 横屏复核保留值、重新唤起数值键盘与保存可达；金额替换由既有专项覆盖。
                expectValue(price,"12.3456")
                price.tap()
                XCTAssertTrue(app.keyboards.firstMatch.exists || app.keyboards.firstMatch.waitForExistence(timeout:3))
                dismissEntryKeyboard()
            }
            let save = app.buttons.matching(NSPredicate(format:"label == %@","保存支出")).firstMatch
            for _ in 0..<5 {
                if save.exists && save.isHittable { break }
                app.webViews.firstMatch.swipeUp()
            }
            XCTAssertTrue(save.exists && save.isHittable,"键盘收起后保存不可达")
            tap("我的")
            tap("记一笔")
            expectValue(price,"12.3456")
        }
        print("IOS_KEYBOARD_NAVIGATION_VERIFIED")
    }

    func test52IosCandidatesAndDate() {
        let original = XCUIDevice.shared.orientation
        defer { XCUIDevice.shared.orientation = original }
        XCUIDevice.shared.orientation = .portrait
        tap("收入")
        let category = app.staticTexts.matching(NSPredicate(format:"label == %@","收入分类")).firstMatch
        // 受管空基线的紧凑折叠项显示摘要，隐藏标题不能作为截图定位目标。
        if !category.exists || !category.isHittable { tap("请选择分类") }
        tap("收入分类")
        tap("搜索或新增")
        let search = entryField("income-category-search","搜索收入分类")
        // WebKit 可留下聚焦的 AX 快照，但上一轮收键盘后原生键盘并未恢复。
        // 只在键盘缺失时对真实搜索框补一次触摸，不向失焦的旧快照发送文字。
        if !app.keyboards.firstMatch.exists {
            search.coordinate(withNormalizedOffset:CGVector(dx:0.99,dy:0.5)).tap()
        }
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout:3))
        app.typeText("其他")
        expectValue(search,"其他")
        tap("其他收入")
        tap("支出")
        app.webViews.firstMatch.swipeUp()
        let dateCount = app.datePickers.count, wheelCount = app.pickerWheels.count
        let hadKeyboard = app.keyboards.firstMatch.exists
        tap("消费时间")
        let picker = XCTNSPredicateExpectation(predicate:NSPredicate { _,_ in
            self.app.datePickers.count > dateCount || self.app.pickerWheels.count > wheelCount
                || !hadKeyboard && self.app.keyboards.firstMatch.exists
        },object:nil)
        XCTAssertEqual(XCTWaiter.wait(for:[picker],timeout:3),.completed,"原生日期选择未打开")
        let done = app.buttons.matching(NSPredicate(format:"label IN %@",["Done","完成"])).allElementsBoundByIndex.last(where: { $0.isHittable })
        if let done { done.tap() } else { app.coordinate(withNormalizedOffset:CGVector(dx:0.1,dy:0.085)).tap() }
        tap("我的")
        tap("记一笔")
        print("IOS_CANDIDATE_DATE_VERIFIED")
    }

    func test53IosLandscapeCandidates() {
        let original = XCUIDevice.shared.orientation
        defer { XCUIDevice.shared.orientation = original }
        XCUIDevice.shared.orientation = .portrait
        tap("收入")
        let initialCategory = app.staticTexts.matching(NSPredicate(format:"label == %@","收入分类")).firstMatch
        if !initialCategory.exists || !initialCategory.isHittable {
            let selectedSummary = app.staticTexts.matching(NSPredicate(format:"label == %@","其他收入")).firstMatch
            tap(selectedSummary.exists && selectedSummary.isHittable ? "其他收入" : "请选择分类")
        }
        // 空基线单例自行建立替换前置；组合中已有该值时不重复前一例的操作。
        let initial = app.staticTexts.matching(NSPredicate(format:"label == %@","其他收入")).firstMatch
        if !initial.exists {
            tap("收入分类")
            tap("搜索或新增")
            entryField("income-category-search","搜索收入分类").typeText("其他")
            tap("其他收入")
        }
        XCUIDevice.shared.orientation = .landscapeLeft
        let rotated = XCTNSPredicateExpectation(predicate:NSPredicate { _,_ in
            let size = self.app.frame.size
            return size.width.isFinite && size.height.isFinite && size.height > 0 && size.width > size.height
        },object:nil)
        XCTAssertEqual(XCTWaiter.wait(for:[rotated],timeout:3),.completed)
        tap("收入")
        let category = app.staticTexts.matching(NSPredicate(format:"label == %@","收入分类")).firstMatch
        if !category.exists || !category.isHittable { tap("其他收入") }
        let input = entryField("income-category","收入分类")
        expectValue(input,"其他收入")
        // WebKit 的 hittable 可包含被固定保存栏覆盖的字段；先把命中中心带入正文。
        for _ in 0..<5 {
            let y = input.frame.midY
            if y > 125 && y < 230 && input.isHittable { break }
            let web = app.webViews.firstMatch
            web.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.48)).press(forDuration:0.1,
                thenDragTo:web.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:y >= 230 ? 0.38 : 0.58)),
                withVelocity:.slow,thenHoldForDuration:0.2)
        }
        XCTAssertTrue(input.frame.midY > 125 && input.frame.midY < 230,"候选输入中心未进入横屏正文")
        let previous = input.value as? String ?? ""
        // 一次点按聚焦；键盘重排后用原生快捷键明确置尾，不再次消费旧 AX 坐标。
        input.coordinate(withNormalizedOffset:CGVector(dx:0.99,dy:0.5)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout:3))
        if !previous.isEmpty && previous != input.placeholderValue {
            app.typeKey(XCUIKeyboardKey.rightArrow.rawValue,modifierFlags:.command)
            app.typeText(String(repeating:XCUIKeyboardKey.delete.rawValue,count:previous.count))
            var observed = "尚未读取"
            let empty = XCTNSPredicateExpectation(predicate:NSPredicate { _,_ in
                guard let value = input.value as? String else { observed = "不可读取"; return false }
                observed = value
                return value.isEmpty || value == input.placeholderValue
            },object:nil)
            XCTAssertEqual(XCTWaiter.wait(for:[empty],timeout:3),.completed,"横屏改选前必须清空旧分类：\(observed)")
        }
        // 截图 CGImage 保留原始像素方向；横屏 OCR 必须应用 UIImage 的方向标记。
        let visibleFrame: () -> [String: CGRect] = {
            let screenshot = XCUIScreen.main.screenshot()
            let diagnostic = FileManager.default.temporaryDirectory.appendingPathComponent("landscape-candidate-\(UUID().uuidString).png")
            do {
                try screenshot.pngRepresentation.write(to: diagnostic)
                print("IOS_CANDIDATE_DIAGNOSTIC=\(diagnostic.path)")
            } catch { print("IOS_CANDIDATE_DIAGNOSTIC_UNAVAILABLE") }
            let image = screenshot.image
            guard let pixels = image.cgImage else { return [:] }
            let handler: VNImageRequestHandler
            switch image.imageOrientation {
            case .up: handler = VNImageRequestHandler(cgImage:pixels,orientation:.up)
            case .down: handler = VNImageRequestHandler(cgImage:pixels,orientation:.down)
            case .left: handler = VNImageRequestHandler(cgImage:pixels,orientation:.left)
            case .right: handler = VNImageRequestHandler(cgImage:pixels,orientation:.right)
            case .upMirrored: handler = VNImageRequestHandler(cgImage:pixels,orientation:.upMirrored)
            case .downMirrored: handler = VNImageRequestHandler(cgImage:pixels,orientation:.downMirrored)
            case .leftMirrored: handler = VNImageRequestHandler(cgImage:pixels,orientation:.leftMirrored)
            case .rightMirrored: handler = VNImageRequestHandler(cgImage:pixels,orientation:.rightMirrored)
            @unknown default: XCTFail("未知截图方向"); return [:]
            }
            let request = VNRecognizeTextRequest()
            request.recognitionLanguages = ["zh-Hans", "en-US"]
            request.usesLanguageCorrection = false
            do { try handler.perform([request]) } catch { return [:] }
            var boxes: [String: CGRect] = [:]
            for result in request.results ?? [] {
                guard let text = result.topCandidates(1).first?.string else { continue }
                if boxes[text] == nil { boxes[text] = result.boundingBox }
            }
            return boxes
        }
        let proof = XCTAttachment(screenshot:XCUIScreen.main.screenshot())
        proof.name = "landscape-candidate-before-selection"; proof.lifetime = .keepAlways; add(proof)
        let choice = app.otherElements.matching(NSPredicate(format:"label == %@","工资")).firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout:3),app.debugDescription)
        // WebKit 键盘平移期间 AX 的布局坐标可能不等于屏幕位置；用可见文字定位，
        // 保留无障碍目标、可点击性及选择后的精确 AX/SQLite 回读，不凭 OCR 判定业务成功。
        let height = app.frame.height
        XCTAssertGreaterThan(app.keyboards.firstMatch.keys.count, 0, "候选操作需要完整软键盘")
        var scene = visibleFrame()
        let keyboardFrame = app.keyboards.firstMatch.frame.intersection(app.frame)
        var keyboardTop = keyboardFrame.minY - app.frame.minY
        guard !keyboardFrame.isNull && !keyboardFrame.isInfinite && keyboardFrame.width > 0 &&
            keyboardTop > 0 && keyboardTop < height else {
            XCTFail("原生键盘边界不可读取：\(keyboardFrame)"); return
        }
        let done = app.buttons.matching(NSPredicate(format: "label IN %@", ["Done", "完成"])).firstMatch
        if done.exists {
            let accessory = done.frame
            if !accessory.isNull && !accessory.isInfinite && accessory.height > 0 && app.frame.contains(accessory) {
                keyboardTop = min(keyboardTop, accessory.minY - app.frame.minY)
            }
        }
        guard let initialToolbar = scene["清除"], let initialField = scene["搜索或新增"] else {
            XCTFail("横屏候选工具条或搜索输入不可见"); return
        }
        var panelTop = max(0, (1 - initialToolbar.maxY) * height - 10)
        var dragSurface = (1 - initialToolbar.midY) * height
        var above = initialToolbar.midY > initialField.midY
        var lastField = initialField
        let candidateBounds: ([String: CGRect]) -> (top: CGFloat, bottom: CGFloat)? = { frame in
            guard let field = frame["搜索或新增"] else {
                XCTFail("横屏搜索输入不可见"); return nil
            }
            let fieldTop = (1 - field.maxY) * height
            let fieldBottom = (1 - field.minY) * height
            let toolbar = frame["清除"]
            if let toolbar {
                let toolbarTop = (1 - toolbar.maxY) * height
                above = toolbarTop < fieldTop
                guard above || toolbarTop > fieldBottom else {
                    XCTFail("候选工具条与输入文字重叠"); return nil
                }
                panelTop = max(0, toolbarTop - 10)
                dragSurface = (1 - toolbar.midY) * height
                lastField = field
            } else if field.intersection(lastField).isNull {
                XCTFail("工具条滚出后输入框已迁移，不能沿用旧面板边界"); return nil
            }
            // 低高度键盘态的工具条可随候选滚出；缺席时保留已观测的同一面板顶部。
            let top = toolbar.map { (1 - $0.minY) * height + 6 } ?? panelTop
            var bottom = min(above ? fieldTop : keyboardTop, keyboardTop) - 6
            if let save = frame["保存收入"] {
                let saveTop = (1 - save.maxY) * height
                if saveTop > top { bottom = min(bottom, saveTop - 6) }
            }
            print("IOS_CANDIDATE_BOUNDS \(above ? "above" : "below") top=\(top) bottom=\(bottom) keyboard=\(keyboardTop)")
            guard panelTop < bottom else { XCTFail("横屏候选没有可见滚动区域：top=\(panelTop) bottom=\(bottom)"); return nil }
            return (top, bottom)
        }
        for _ in 0..<3 {
            guard let bounds = candidateBounds(scene), let field = scene["搜索或新增"] else { return }
            if let visible = scene["工资"] {
                let center = (1 - visible.midY) * height
                if center > bounds.top && center < bounds.bottom { break }
            }
            // 工具条占满窗口时从其空白表面起拖；不能把面板与输入框之间的间隙当作内容区。
            let from = min(scene["清除"] == nil ? panelTop + 12 : dragSurface, bounds.bottom - 4)
            guard from > panelTop else { XCTFail("候选面板没有安全拖动起点"); return }
            let to = max(1,from - 44)
            let origin = app.coordinate(withNormalizedOffset:.zero)
            let x = field.midX * app.frame.width
            origin.withOffset(CGVector(dx:x,dy:from)).press(forDuration:0.1,
                thenDragTo:origin.withOffset(CGVector(dx:x,dy:to)),withVelocity:.slow,thenHoldForDuration:0.2)
            scene = visibleFrame()
        }
        guard let visible = scene["工资"], let bounds = candidateBounds(scene) else {
            XCTFail("有界滚动后工资候选仍不可见"); return
        }
        let center = (1 - visible.midY) * height
        XCTAssertTrue(center > bounds.top && center < bounds.bottom,"候选实际点击点必须位于真实内容区且避开键盘及保存栏")
        XCTAssertTrue(choice.isHittable,app.debugDescription)
        app.coordinate(withNormalizedOffset:CGVector(dx:visible.midX,dy:1 - visible.midY)).tap()
        dismissSearchKeyboard()
        expectValue(input,"工资")
        appears("记一笔")
        // 选择完成后原有下拉关闭，金额与提交动作仍可访问。
        XCTAssertTrue(entryField("income-amount","收入金额").exists)
        let save = app.buttons.matching(NSPredicate(format:"label == %@","保存收入")).firstMatch
        for _ in 0..<4 {
            if save.exists && save.isHittable { break }
            app.webViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(save.exists && save.isHittable)
        print("IOS_LANDSCAPE_CANDIDATE_VERIFIED")
    }

    private func openKind(_ label: String) {
        openIndex()
        tap(label)
        appears("新增")
    }

    private func nameField() -> XCUIElement {
        let field = app.textFields.matching(NSPredicate(format: "label == '名称' OR identifier == 'dictionary-name'")).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), app.debugDescription)
        return field
    }

    private func create(_ value: String) {
        tap("新增")
        let field = nameField()
        field.tap()
        field.typeText(value)
        // 新增页与确认按钮同名；只选择当前顶层可点按控件。
        tap("新增")
        appears("管理" + value)
    }

    func test01CreateProduct() {
        openKind("商品")
        create("Touch Created")
    }

    func test02RenameProduct() {
        openKind("商品")
        tap("管理Touch Created")
        tap("修改名称")
        XCTAssertTrue(app.buttons["保存名称"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["保存名称"].isEnabled)
        let field = nameField()
        guard let old = field.value as? String else { XCTFail("名称原值不可读取"); return }
        // 聚焦输入正文，避免靠右边界的点按不能建立原生输入会话。
        print("RENAME_FIELD_FRAME \(field.frame)")
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3), "名称输入的原生键盘尚未就绪\n\(app.debugDescription)")
        XCTAssertGreaterThan(app.keyboards.firstMatch.keys.count, 0)
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: max(1, old.count)) + "Touch Renamed")
        expectValue(field, "Touch Renamed")
        // 模态弹窗不暴露 UIKit 完成按钮；使用原保存动作结束编辑，不依赖系统工具栏。
        tap("保存名称")
        disappears(app.keyboards.firstMatch)
        appears("Touch Renamed")
        tap("关闭")
        appears("管理Touch Renamed")
        XCTAssertFalse(matching("管理Touch Created").firstMatch.exists)
        print("DICTIONARY_TOUCH_CREATED_RENAMED")
    }

    func test03CreateCategory() { openKind("支出分类"); create("Touch Category") }
    func test04CreateUnit() { openKind("单位"); create("Touch Unit") }
    func test05CreateFunding() { openKind("资金渠道"); create("Touch Funding") }

    private func openProducts() {
        tap("记一笔")
        tap("选择或新增商品")
        appears("触摸合并目标")
    }

    func test06DisableCandidates() {
        openKind("商品")
        tap("管理触摸维护商品")
        tap("停用")
        appears("停用触摸维护商品？")
        tap("停用")
        disappears(matching("停用触摸维护商品？").firstMatch)
        openProducts()
        XCTAssertFalse(matching("触摸维护商品").firstMatch.exists, "停用商品仍在新候选")
    }

    func test07RestoreCandidates() {
        openKind("商品")
        tap("管理触摸维护商品")
        tap("恢复")
        openProducts()
        appears("触摸维护商品")
        print("DICTIONARY_TOUCH_DISABLED_RESTORED_CANDIDATES")
    }

    private func previewMerge(source: String = "触摸合并源", target: String = "触摸合并目标", entries: String = "1 条", templates: String = "1 项") {
        tap("管理" + source)
        tap("合并到其他商品")
        tapVisibleText("请选择")
        let wheel = app.pickerWheels.firstMatch
        if wheel.waitForExistence(timeout: 2) {
            wheel.adjust(toPickerWheelValue: target)
            if app.buttons["Done"].isHittable {
                app.buttons["Done"].tap()
            } else {
                tap("完成")
            }
        } else {
            tap(target)
        }
        tap("预览合并影响")
        appears(entries)
        appears(templates)
        tap("继续合并")
        appears("确认合并商品？")
    }

    func test08MergeCancel() {
        openKind("商品")
        previewMerge()
        tap("取消")
        disappears(matching("确认合并商品？").firstMatch)
        tap("关闭")
        tap("关闭")
        appears("管理触摸合并源")
        print("DICTIONARY_TOUCH_MERGE_CANCELLED")
    }

    func test09MergeConfirm() {
        openKind("商品")
        previewMerge()
        tap("确认合并")
        disappears(matching("管理触摸合并源").firstMatch)
        appears("管理触摸合并目标")
    }

    func test10RelaunchedMergeCandidates() {
        app.terminate()
        app.launch()
        activateWebContent()
        appears("记一笔", timeout: 20)
        // 合并后的管理列表已在 test09 验证；重启后直接验证原记账页的候选重读。
        openProducts()
        XCTAssertFalse(matching("触摸合并源").firstMatch.exists)
        print("DICTIONARY_TOUCH_MERGE_CANCEL_CONFIRMED_RELAUNCHED")
    }

    /// 定位指定字典项前走原搜索控件，不假设该项在未筛选列表的可见区域。
    private func searchDictionary(kind: String, text: String) {
        openKind(kind)
        let field = app.searchFields.matching(NSPredicate(format: "label == %@", "搜索" + kind)).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        if let value = field.value as? String, !value.isEmpty, value != field.placeholderValue {
            tap("清空搜索")
        }
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        field.typeText(text)
        dismissSearchKeyboard()
        // 与金额输入一致：先完成原生编辑，再核对精确值，不重放输入。
        expectValue(field, text)
    }

    /// 搜索清空后输入仍保持焦点；离开前显式收起软键盘，不能依赖底部导航仍可触摸。
    private func dismissSearchKeyboard() {
        dismissNativeKeyboard()
    }

    private func dismissNativeKeyboard() {
        guard app.keyboards.firstMatch.exists else { return }
        let buttons = app.buttons.matching(NSPredicate(format: "label IN %@", ["Done", "完成"]))
        var target: CGRect?
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let screen = self.app.frame
            // UIKit 可能返回有效边界却缺少激活点，查询 isHittable 本身就会导致 XCTest 失败。
            // 从同一快照核对按钮可用性与屏内范围，首项是旧节点时再查其他候选。
            let usableFrame: (XCUIElement) -> CGRect? = { button in
                guard button.exists, let snapshot = try? button.snapshot(), snapshot.isEnabled else { return nil }
                let frame = snapshot.frame
                guard !frame.isNull && !frame.isInfinite && frame.width > 0 && frame.height > 0 &&
                    screen.contains(frame) else { return nil }
                return frame
            }
            target = usableFrame(buttons.firstMatch)
            if target == nil {
                target = buttons.allElementsBoundByIndex.reversed().lazy.compactMap(usableFrame).first
            }
            return target != nil
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 3), .completed, "原生键盘缺少屏内可用的完成按钮")
        guard let target else { return }
        let screen = app.frame
        app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
            .withOffset(CGVector(dx: target.midX - screen.minX, dy: target.midY - screen.minY)).tap()
        disappears(app.keyboards.firstMatch)
    }

    private func searchAndGoToLastPage(kind: String, prefix: String) {
        searchDictionary(kind: kind, text: prefix)
        if kind == "单位" {
            // WebKit 将 HTML radio 暴露为 Switch；不能点到列表里同名的状态文案。
            let activeFilter = app.switches.matching(NSPredicate(format: "label == '启用'")).firstMatch
            XCTAssertTrue(activeFilter.waitForExistence(timeout: 10))
            activeFilter.tap()
        }
        appears("管理" + prefix + "00")
        for _ in 0..<8 {
            if matching("下一页").allElementsBoundByIndex.contains(where: { $0.isHittable }) { break }
            app.swipeUp()
        }
        tap("下一页")
        appears("管理" + prefix + "20")
    }

    func test11ProductLastPage() {
        searchAndGoToLastPage(kind: "商品", prefix: "PageProduct")
    }

    func test12MergeLastPageProduct() {
        previewMerge(source: "PageProduct20", target: "PageProduct00", entries: "0 条", templates: "0 项")
        tap("确认合并")
        appears("管理PageProduct00")
        XCTAssertFalse(matching("管理PageProduct20").firstMatch.exists)
        XCTAssertFalse(matching("没有匹配项").firstMatch.exists)
        XCTAssertEqual(app.searchFields.firstMatch.value as? String, "PageProduct")
        print("DICTIONARY_TOUCH_LAST_PAGE_MERGE_RECOVERED")
    }

    func test13UnitLastPage() {
        searchAndGoToLastPage(kind: "单位", prefix: "PageUnit")
    }

    func test14DisableLastPageUnit() {
        tap("管理PageUnit20")
        tap("停用")
        appears("停用PageUnit20？")
        tap("停用")
        disappears(matching("停用PageUnit20？").firstMatch)
        appears("管理PageUnit00")
        XCTAssertFalse(matching("管理PageUnit20").firstMatch.exists)
        XCTAssertFalse(matching("没有匹配项").firstMatch.exists)
        XCTAssertEqual(app.searchFields.firstMatch.value as? String, "PageUnit")
        print("DICTIONARY_TOUCH_LAST_PAGE_DISABLE_RECOVERED")
    }

    private func entryField(_ id: String, _ label: String) -> XCUIElement {
        let field = app.textFields.matching(NSPredicate(format: "identifier == %@ OR label == %@", id, label)).firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), app.debugDescription)
        return field
    }

    private func replaceEntryField(_ id: String, _ label: String, _ value: String, afterBlur: String? = nil) {
        let field = entryField(id, label)
        guard let old = field.value as? String else {
            XCTFail("无法读取\(label)的原值")
            return
        }
        // 聚焦与光标置尾只点按一次。键盘弹起会使表单上移，第二次点按可能消费过时 AX 坐标而失焦。
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        XCTAssertGreaterThan(app.keyboards.firstMatch.keys.count, 0)
        // 清空后 WebKit 的 AX 输入节点可能换代；交给当前原生键盘一次完成替换，
        // 不再用已清空节点的焦点快照续发输入。目标字段与 SQLite 回读仍必须精确匹配。
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: max(1, old.count)) + value)
        // 结束原生编辑后再核对 AX 值，避免编辑中的 WebKit 快照仍显示旧值；不重复输入。
        dismissEntryKeyboard()
        expectValue(field, afterBlur ?? value)
    }

    private func dismissEntryKeyboard() {
        dismissNativeKeyboard()
    }

    private func tapLedgerRow(_ title: String, kind: String) {
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", kind + " " + title)).firstMatch
        let button = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        let text = app.staticTexts.matching(NSPredicate(format: "label == %@", title)).firstMatch
        var box: CGRect?
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            if button.exists && button.isHittable || text.exists && text.isHittable || row.exists && row.isHittable {
                return true
            }
            // 原明细行会把类型、名称及金额识别为同一文本块；只在该行内定位唯一合成名称。
            box = self.visualText(title, containing: true)
            return box != nil
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed, "找不到账目行 \(title)\n\(app.debugDescription)")
        if row.exists && row.isHittable {
            row.tap()
        } else if button.exists && button.isHittable {
            button.tap()
        } else if text.exists && text.isHittable {
            text.tap()
        } else if let box {
            app.coordinate(withNormalizedOffset: CGVector(dx: box.midX, dy: 1 - box.midY)).tap()
        }
    }

    private func expectSavedSummary(_ title: String, _ description: String) {
        // 持久结果卡可能位于折叠线下，直接等待精确 AX 文本，不触发整屏 OCR。
        for label in ["刚刚保存", title, description] {
            XCTAssertTrue(app.staticTexts[label].waitForExistence(timeout: 3), "缺少保存摘要：\(label)")
        }
        let undo = app.buttons.matching(NSPredicate(format: "label == %@", "撤销")).firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 3))
        XCTAssertTrue(undo.isEnabled)
    }

    func test15ExpensePrepareSave() {
        tap("记一笔")
        // 前一组可保留收入偏好；经原页面建立类型前置，不依赖默认支出或改写偏好文件。
        tap("收入")
        tap("支出")
        tap("选择或新增商品")
        tap("测试苹果")
        replaceEntryField("expense-quantity", "数量", "1.250", afterBlur: "1.25")
        replaceEntryField("expense-paid-amount", "实付金额", "15.00", afterBlur: "15")
        dismissEntryKeyboard()
        tap("保存支出")
        // 原页面持续结果卡证明保存完成；短暂 toast 可能在 WebKit 快照返回前消失。
        expectSavedSummary("测试苹果 · −¥15", "测试水果 · 测试现金")
        app.terminate()
    }

    func test15ExpenseRestart() {
        // setUp 从已终止状态启动并激活 WebKit；这一步与保存、字段回读各自受 60 秒限制。
        XCTAssertEqual(app.state, .runningForeground)
        appears("记一笔")
        // 上一进程的输入会话随终止失效。先在新 WebView 核对空搜索键盘，再进行明细回填和下一笔输入。
        test00DebugKeyboardReady()
    }

    private func ensureEntryReadbackDates() throws {
        // 检查点可能跨日。连续回读时明细保留上一笔的范围，相同条件下“应用筛选”禁用。
        let applied = app.buttons["修改日期，当前2001-01-01 至 2099-12-31"]
        XCTAssertTrue(app.buttons["筛选"].waitForExistence(timeout: 3))
        if !applied.exists {
            tap("筛选")
            selectReportControl("ledger-range", label: "日期范围", option: "指定日期")
            try setReportDate("ledger-start-date", label: "开始日期", date: "2001-01-01")
            try setReportDate("ledger-end-date", label: "结束日期", date: "2099-12-31")
            XCTAssertTrue(app.buttons["应用筛选"].isEnabled)
            tap("应用筛选")
        }
        XCTAssertTrue(applied.waitForExistence(timeout: 3))
    }

    func test15ExpenseWriteReopen() throws {
        tap("明细")
        try ensureEntryReadbackDates()
        tapLedgerRow("测试苹果", kind: "支出")
        appears("编辑支出")
        expectValue(entryField("expense-paid-amount", "实付金额"), "15")
        expectValue(entryField("expense-unit-price", "单价"), "12.3456")
        expectValue(entryField("expense-quantity", "数量"), "1.25")
        // 完整入口与 entry-cycle 连续执行下一条；明确关闭原编辑抽屉，交回底部导航。
        tap("关闭")
        disappears(matching("编辑支出").firstMatch)
        print("ENTRY_TOUCH_EXPENSE_REOPEN_VERIFIED")
    }

    func test16IncomeAConfigure() {
        tap("记一笔")
        replaceEntryField("expense-unit-price", "单价", "77")
        tap("收入")
        tap("选择或填写收入名称")
        tap("测试工资")
        tap("分类")
        tap("收入分类")
        tap("工资")
        tap("付款方")
        tap("合成公司")
        tap("收款方式")
        tap("测试现金")
    }

    func test16IncomeBSaveContinue() {
        replaceEntryField("income-amount", "收入金额", "1000.00", afterBlur: "1000")
        dismissEntryKeyboard()
        tap("保存并继续")
        // 成功提示仅停留两秒，XCTest 的点按后空闲等待可能晚于提示关闭。
        // 触摸验收核对同一保存的持久摘要与撤销入口；提示及自动关闭由组件回归验证。
        expectSavedSummary("测试工资 · +¥1,000", "合成公司 · 工资 · 测试现金")
        let amount = entryField("income-amount", "收入金额")
        guard let old = amount.value as? String, old.isEmpty || old == amount.placeholderValue else {
            XCTFail("金额不可读或不为空，不能视为已清空")
            return
        }
        appears("测试现金")
        tap("支出")
        expectValue(entryField("expense-unit-price", "单价"), "77")
        tap("收入")
    }

    func test16IncomeCFocusHandoff() throws {
        // 只复现数值编辑器到备注编辑器的原生输入窗口交接，不重放保存或更改金额。
        tap("记一笔")
        tap("收入")
        let amount = entryField("income-amount", "收入金额")
        let original = try XCTUnwrap(amount.value as? String)
        amount.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        dismissEntryKeyboard()
        dismissEntryKeyboard() // 已收起必须是无操作，不能转成 swipe 或再次输入。
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        expectValue(amount, original)
        print("ENTRY_TOUCH_KEYBOARD_HANDOFF_READY")
    }

    func test16IncomeContinueEdit() throws {
        tap("明细")
        try ensureEntryReadbackDates()
        tapLedgerRow("测试工资", kind: "收入")
        appears("编辑收入")
        tap("补充信息")
        let note = app.textViews.firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 3))
        // 备注框位于抽屉底部，点其上部可见内容，避免 AX 为中心点重新滚动编辑器。
        XCTAssertGreaterThan(note.frame.height, 0)
        note.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.1)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        XCTAssertGreaterThan(app.keyboards.firstMatch.keys.count, 0)
        note.typeText("T6 edited")
        expectValue(note, "T6 edited")
        dismissEntryKeyboard()
        expectValue(note, "T6 edited")
        tap("保存修改")
        appears("收入修改已保存。")
        print("ENTRY_TOUCH_INCOME_CONTINUE_EDIT_VERIFIED")
    }

    func test17ExpenseTemplateUpsert() {
        tap("明细")
        tapLedgerRow("日常苹果", kind: "支出")
        appears("编辑支出")
        for _ in 0..<2 {
            tap("更多操作")
            tap("保存为日常支出")
            disappears(app.buttons.matching(NSPredicate(format: "label == %@", "保存为日常支出")).firstMatch)
        }
        tap("关闭")
        disappears(matching("编辑支出").firstMatch)
        print("PERSONAL_TOUCH_EXPENSE_TEMPLATE_UPSERT")
    }

    func test18ExpenseTemplateFill() {
        tap("记一笔")
        tap("支出")
        // The expected first-clock notice covers the heading; use its existing close action.
        let notice = matching("到期清理已延期：尚无时钟观测基线。").firstMatch
        if notice.exists {
            tap("关闭提示")
            disappears(notice)
        }
        tap("日常支出")
        tap("日常苹果")
        expectValue(entryField("expense-paid-amount", "实付金额"), "15")
        expectValue(entryField("expense-unit-price", "单价"), "12.3456")
        tap("补充信息")
        let note = app.textViews.firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 3))
        guard let value = note.value as? String else {
            XCTFail("模板备注不可读，不能视为已清空")
            return
        }
        XCTAssertTrue(value.isEmpty || value == note.placeholderValue)
        print("PERSONAL_TOUCH_EXPENSE_TEMPLATE_FILL")
    }

    func test19DisableTemplateUnit() {
        searchDictionary(kind: "单位", text: "日常份")
        tap("管理日常份")
        tap("停用")
        appears("停用日常份？")
        tap("停用")
        disappears(matching("停用日常份？").firstMatch)
        print("PERSONAL_TOUCH_TEMPLATE_UNIT_DISABLED")
    }

    func test20TemplateFallbackRemove() {
        tap("记一笔")
        tap("支出")
        // The expected first-clock notice covers the heading; use its existing close action.
        let notice = matching("到期清理已延期：尚无时钟观测基线。").firstMatch
        if notice.exists {
            tap("关闭提示")
            disappears(notice)
        }
        tap("日常支出")
        tap("日常苹果")
        appears("模板中的部分选项已不可用")
        expectValue(entryField("expense-paid-amount", "实付金额"), "15")
        tap("日常支出")
        tap("移除日常模板：日常苹果")
        disappears(app.buttons.matching(NSPredicate(format: "label == %@", "移除日常模板：日常苹果")).firstMatch)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "移除日常模板：")).firstMatch.exists)
        tap("关闭")
        print("PERSONAL_TOUCH_TEMPLATE_FALLBACK_REMOVE")
    }

    func test21IncomeTemplateCycle() {
        tap("明细")
        tapLedgerRow("日常工资", kind: "收入")
        appears("编辑收入")
        tap("更多操作")
        tap("保存为日常收入")
        disappears(app.buttons.matching(NSPredicate(format: "label == %@", "保存为日常收入")).firstMatch)
        tap("关闭")
        tap("记一笔")
        tap("收入")
        // The expected first-clock notice covers the heading; use its existing close action.
        let notice = matching("到期清理已延期：尚无时钟观测基线。").firstMatch
        if notice.exists {
            tap("关闭提示")
            disappears(notice)
        }
        tap("日常收入")
        tap("日常工资")
        expectValue(entryField("income-amount", "收入金额"), "1000")
        tap("日常收入")
        tap("移除日常模板：日常工资")
        appears("还没有日常模板")
        tap("关闭")
        print("PERSONAL_TOUCH_INCOME_TEMPLATE_CYCLE")
    }

    func test22PrepareDualDrafts() {
        tap("记一笔")
        tap("支出")
        // 空输入/零值与小数旧值都必须完整替换，最终草稿仍分别为 77 和 222。
        replaceEntryField("expense-paid-amount", "实付金额", "0")
        replaceEntryField("expense-paid-amount", "实付金额", "77")
        tap("收入")
        replaceEntryField("income-amount", "收入金额", "1234.56")
        replaceEntryField("income-amount", "收入金额", "222")
        dismissEntryKeyboard()
        // 真实 Home/终止 App；不派发 JS 或直接写库来代替后台落盘。
        XCUIDevice.shared.press(.home)
        app.terminate()
        print("PERSONAL_TOUCH_DUAL_DRAFTS_BACKGROUND_TERMINATED")
    }

    func test23SaveThemePreference() {
        tap("我的")
        tap("外观")
        tap("夜晚")
        tap("关闭")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", "外观", "夜晚")).firstMatch.waitForExistence(timeout: 5))
        tap("明细默认范围")
        tapVisibleText("今天")
        tap("本周")
        tap("关闭")
        print("PERSONAL_TOUCH_THEME_SAVED")
    }

    func test24RelaunchPersonalState() {
        app.terminate()
        app.launch()
        activateWebContent()
        appears("记一笔")
        expectValue(entryField("income-amount", "收入金额"), "222")
        tap("支出")
        expectValue(entryField("expense-paid-amount", "实付金额"), "77")
        tap("收入")
        tap("我的")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", "外观", "夜晚")).firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", "明细默认范围", "本周")).firstMatch.waitForExistence(timeout: 5))
        tap("记一笔")
        expectValue(entryField("income-amount", "收入金额"), "222")
        print("PERSONAL_TOUCH_DRAFTS_THEME_RELAUNCH_VERIFIED")
    }

    func test25ResetPreferencesKeepsDrafts() {
        tap("我的")
        tap("恢复默认偏好")
        tap("确认恢复")
        disappears(app.buttons.matching(NSPredicate(format: "label == %@", "确认恢复")).firstMatch)
        tap("记一笔")
        expectValue(entryField("expense-paid-amount", "实付金额"), "77")
        print("PERSONAL_TOUCH_RESET_KEEPS_DRAFTS")
    }

    func test26AdjustmentCreate() {
        tap("明细")
        tap("有效账单")
        tapLedgerRow("生命周期苹果", kind: "支出")
        tap("更多操作")
        tap("记录退款/报销")
        let amount = entryField("adjustment-amount", "调整金额")
        guard let old = amount.value as? String, old.isEmpty || old == amount.placeholderValue else {
            XCTFail("金额不可读或不为空，不能视为已清空")
            return
        }
        amount.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        amount.typeText("3")
        XCTAssertLessThan(app.frame.width, app.frame.height)
        dismissEntryKeyboard()
        expectValue(amount, "3")
        tap("保存调整")
        disappears(app.textFields.matching(NSPredicate(format: "identifier == %@ OR label == %@", "adjustment-amount", "调整金额")).firstMatch)
        tap("关闭")
        tap("关闭")
        appears("已调整", timeout: 5, containing: true)
        print("LIFECYCLE_TOUCH_REFUND_SAVED")
    }

    func test27AdjustmentLimits() {
        tap("明细")
        tapLedgerRow("生命周期苹果", kind: "支出")
        tap("更多操作")
        tap("记录退款/报销")
        let amount = entryField("adjustment-amount", "调整金额")
        guard let old = amount.value as? String, old.isEmpty || old == amount.placeholderValue else {
            XCTFail("金额不可读或不为空，不能视为已清空")
            return
        }
        amount.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        amount.typeText("13")
        XCTAssertLessThan(app.frame.width, app.frame.height)
        dismissEntryKeyboard()
        expectValue(amount, "13")
        appears("当前最多还可调整")
        XCTAssertTrue(app.buttons["保存调整"].exists)
        XCTAssertFalse(app.buttons["保存调整"].isEnabled)
        tap("关闭")
        tap("放弃并离开")
        // 关闭原上下文层，返回原编辑层；原实付保护继续生效。
        tap("关闭")
        replaceEntryField("expense-paid-amount", "实付金额", "2")
        dismissEntryKeyboard()
        appears("实付金额不能低于已生效退款/报销合计")
        XCTAssertTrue(app.buttons["保存修改"].exists)
        XCTAssertFalse(app.buttons["保存修改"].isEnabled)
        tap("关闭")
        tap("放弃并离开")
        print("LIFECYCLE_TOUCH_LIMITS_PRESERVED")
    }

    func test28SourceTrashRestore() {
        tap("明细")
        tap("有效账单")
        tapLedgerRow("生命周期苹果", kind: "支出")
        tap("更多操作")
        tap("移入回收站")
        disappears(matching("编辑支出").firstMatch)
        tap("回收站")
        tapLedgerRow("生命周期苹果", kind: "支出")
        tap("更多操作")
        tap("恢复到账目")
        tap("有效账单")
        tapLedgerRow("生命周期苹果", kind: "支出")
        expectValue(entryField("expense-paid-amount", "实付金额"), "15")
        tap("更多操作")
        tap("移入回收站")
        tap("回收站")
        print("LIFECYCLE_TOUCH_SOURCE_FREEZE_RESTORE")
    }

    func test29LinkedPurgeCancelConfirm() {
        tap("明细")
        tap("回收站")
        tapLedgerRow("生命周期苹果", kind: "支出")
        tap("更多操作")
        tap("永久删除并联动清理 1 条调整")
        appears("确认永久删除？")
        tap("取消")
        tap("永久删除并联动清理 1 条调整")
        appears("确认永久删除？")
        tap("永久删除")
        disappears(matching("确认永久删除？").firstMatch)
        disappears(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "支出 生命周期苹果")).firstMatch)
        print("LIFECYCLE_TOUCH_LINKED_PURGE_CONFIRMED")
    }

    func test30AutomaticCleanup() {
        tap("明细")
        tap("回收站")
        tapLedgerRow("生命周期保留收入", kind: "收入")
        appears("恢复期限")
        tap("关闭")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "生命周期到期收入")).firstMatch.exists)
        print("LIFECYCLE_TOUCH_AUTOMATIC_CLEANUP")
    }

    private func scrollLedgerEnd() -> Int {
        // 分页限定本场景资金渠道，前序账目及其日期保持不变。
        // 期待值来自已知夹具，不读取页面计数反推，也不删除前序数据。
        let expected = 23
        do {
            let scenario = try OwnedSimulatorTestContext.requestedScenario()
            guard scenario == "full-query-cycle" else { XCTFail("未知明细夹具上下文"); return 0 }
        } catch {
            let error = error as NSError
            guard error.domain == "OwnedSimulatorTestContext", error.code == 1,
                  error.localizedDescription.contains("（missing-scenario）") else {
                XCTFail("明细夹具清单无效：\(error)"); return 0
            }
            // 旧的非借用完整入口使用 native-* 清单；局部入口始终为 ios-debug-*。
            let folder = URL(fileURLWithPath: ProcessInfo.processInfo.environment["MYBILL_TEST_CONTEXT_FILE"]!)
                .deletingLastPathComponent().lastPathComponent
            if !folder.hasPrefix("native-") && !folder.hasPrefix("ios-debug-") { XCTFail("未知明细夹具归属"); return 0 }
        }
        for _ in 0..<7 {
            let more = app.buttons.matching(NSPredicate(format: "label == %@", "加载更多")).firstMatch
            let end = matching("已显示全部结果").firstMatch
            if more.exists && more.isHittable || end.exists && end.isHittable { return expected }
            app.webViews.firstMatch.swipeUp()
        }
        return expected
    }

    func test31LedgerPagingSearch() {
        tap("收支明细")
        tap("筛选")
        tap("不限")
        tap("明细现金")
        tap("应用筛选")
        XCTAssertTrue(app.buttons["修改资金渠道，当前明细现金"].waitForExistence(timeout: 3))
        _ = scrollLedgerEnd()
        appears("已加载 20 笔")
        tap("加载更多")
        let expected = scrollLedgerEnd()
        appears("已加载 \(expected) 笔")
        let search = app.searchFields.firstMatch
        search.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3), "编辑返回后搜索键盘未就绪")
        search.typeText("查询工资20")
        expectValue(search, "查询工资20")
        dismissSearchKeyboard()
        appears("已加载 1 笔")
        appears("超长名称用于检查", containing: true)
        tap("清空搜索")
        print("LEDGER_QUERY_TOUCH_PAGING_SEARCH_VERIFIED")
    }

    func test32LedgerFilterReset() {
        tap("收支明细")
        let search = app.searchFields.firstMatch
        search.tap()
        search.typeText("查询工资20")
        dismissEntryKeyboard()
        appears("已加载 1 笔")
        tap("筛选")
        tapVisibleText("今天")
        tap("本月")
        tapVisibleText("全部")
        tap("收入")
        if matching("不限").firstMatch.exists {
            tap("不限")
            tap("明细现金")
        }
        tap("应用筛选")
        XCTAssertTrue(app.buttons["修改资金渠道，当前明细现金"].waitForExistence(timeout: 3))
        appears("已加载 1 笔")
        tap("清空搜索")
        search.tap()
        search.typeText("no-matching-t9")
        dismissEntryKeyboard()
        appears("没有匹配的明细")
        tap("清除筛选")
        _ = scrollLedgerEnd()
        appears("已加载 20 笔")
        print("LEDGER_QUERY_TOUCH_FILTER_RESET_VERIFIED")
    }

    func test33LedgerEditReturn() {
        let tapQueryIncomeRow = { (title: String, allowScroll: Bool) in
            let rows = self.app.otherElements.matching(NSPredicate(format: "label BEGINSWITH %@", "收入 " + title + "，"))
            let list = self.app.otherElements.matching(NSPredicate(format: "label BEGINSWITH %@", "收支明细列表")).firstMatch
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                rows.count == 1 && list.exists
            }, object: nil)
            guard XCTWaiter.wait(for: [ready], timeout: 5) == .completed else {
                XCTFail("明细收入行尚未唯一加载：\(title)")
                return
            }
            for attempt in 0..<3 {
                guard rows.count == 1, list.exists else {
                    XCTFail("明细收入行或列表在定位时变化")
                    return
                }
                let frame = rows.firstMatch.frame
                let bounds = list.frame.intersection(self.app.frame)
                guard !frame.isNull, !frame.isInfinite, frame.width > 0, frame.height > 0,
                      !bounds.isNull, !bounds.isInfinite else {
                    XCTFail("明细收入行或列表边界无效")
                    return
                }
                if bounds.contains(CGPoint(x: frame.midX, y: frame.midY)) {
                    rows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                    return
                }
                // 完整夹具含前序业务行；首次定位最多两次滚动，返回后不补滚动。
                guard allowScroll && attempt < 2 else {
                    XCTFail("明细收入行未保持在可见列表内：\(title)")
                    return
                }
                if frame.midY < bounds.minY { self.app.webViews.firstMatch.swipeDown() }
                else { self.app.webViews.firstMatch.swipeUp() }
            }
        }
        tap("收支明细")
        tap("筛选")
        tap("不限")
        tap("明细现金")
        tap("应用筛选")
        XCTAssertTrue(app.buttons["修改资金渠道，当前明细现金"].waitForExistence(timeout: 3))
        let expected = scrollLedgerEnd()
        tap("加载更多")
        _ = scrollLedgerEnd()
        tapQueryIncomeRow("查询工资00", true)
        appears("编辑收入")
        tap("补充信息")
        let note = app.textViews.firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 3))
        note.tap()
        note.typeText("T9 edited")
        dismissEntryKeyboard()
        tap("保存修改")
        disappears(matching("编辑收入").firstMatch)
        appears("已加载 \(expected) 笔")
        tap("我的")
        appears("默认资金渠道")
        tap("收支明细")
        tapQueryIncomeRow("查询工资00", false)
        appears("编辑收入")
        tap("补充信息")
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 3))
        expectValue(app.textViews.firstMatch, "T9 edited")
        tap("关闭")
        print("LEDGER_QUERY_TOUCH_EDIT_RETURN_VERIFIED")
    }

    func test34LedgerUnicodeInput() {
        tap("收支明细")
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 3))
        let frame = search.frame
        let bounds = app.frame
        guard !frame.isNull, !frame.isInfinite, frame.width > 0, frame.height > 0,
              bounds.contains(CGPoint(x: frame.midX, y: frame.midY)) else {
            XCTFail("搜索框没有可用的原生触摸位置")
            return
        }
        // 长文本输入可使 WebKit 丢失字段的 AX 焦点；用已核验的原位触摸恢复，值仍严格回读。
        let focusSearch = {
            self.app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
                .withOffset(CGVector(dx: frame.midX - bounds.minX, dy: frame.midY - bounds.minY)).tap()
            XCTAssertTrue(self.app.keyboards.firstMatch.waitForExistence(timeout: 3), "搜索键盘未就绪")
        }
        focusSearch()
        let full = String(repeating: "😀", count: 200)
        app.typeText(full)
        focusSearch()
        expectValue(app.searchFields.firstMatch, full)
        focusSearch()
        app.typeText("新")
        expectValue(app.searchFields.firstMatch, full)
        tap("清空搜索")
        print("LEDGER_QUERY_TOUCH_UNICODE_INPUT_200_ACCEPTED_201_REJECTED")
    }

    private func pasteIntoSearch(_ field: XCUIElement, text: String) {
        UIPasteboard.general.string = text
        field.tap()
        field.press(forDuration: 1.1)
        // 走系统编辑菜单的真实粘贴，不使用 typeText 或 JS 模拟剪贴板。
        let paste = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR label == %@", "粘贴", "Paste"))
            .allElementsBoundByIndex.first { $0.isHittable }
        if let paste { paste.tap() } else { tap("粘贴") }
        let allow = app.alerts.buttons.matching(NSPredicate(format: "label CONTAINS %@ OR label CONTAINS %@", "允许粘贴", "Allow Paste")).firstMatch
        if allow.waitForExistence(timeout: 1) { allow.tap() }
    }

    func test35LedgerUnicodePaste() {
        tap("收支明细")
        let search = app.searchFields.firstMatch
        // 单用例与组合运行都从空查询开始；不依赖 test34 的结果。
        let clear = app.buttons.matching(NSPredicate(format: "label == %@", "清空搜索")).firstMatch
        if clear.exists { clear.tap() }
        let full = String(repeating: "😀", count: 199) + "中"
        pasteIntoSearch(search, text: full + "多")
        XCTAssertTrue((search.value as? String ?? "").isEmpty || search.value as? String == "搜索账目")
        pasteIntoSearch(search, text: full)
        expectValue(search, full)
        search.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        search.typeText("多")
        expectValue(search, full)
        tap("清空搜索")
        print("LEDGER_QUERY_TOUCH_UNICODE_PASTE_200_ACCEPTED_201_REJECTED")
    }

    private func reportControl(_ id: String, label: String) -> XCUIElement {
        let field = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", id, label)).firstMatch
        XCTAssertTrue(field.exists || field.waitForExistence(timeout: 3), "缺少报表选择器 \(label)")
        return field
    }

    private func selectReportControl(_ id: String, label: String, option: String) {
        let field = reportControl(id, label: label)
        // 原生 select 的当前项由 value 表达；已选目标无需再打开同一菜单。
        if field.value as? String == option { return }
        field.tap()
        tap(option)
        expectValue(field, option)
    }

    /// 仅测试资源，和 Python 夹具/真实 SQLite 回归共用；生产 App 不包含该文件。
    private struct ReportTouchFixture: Decodable {
        let startDate: String
        let endDate: String
        let periods: [String: String]
    }

    private func reportFixture() throws -> ReportTouchFixture {
        let url = try XCTUnwrap(Bundle(for: DictionaryTouchTests.self).url(forResource: "reportTouchFixture", withExtension: "json"))
        return try JSONDecoder().decode(ReportTouchFixture.self, from: Data(contentsOf: url))
    }

    private func setReportDate(_ id: String, label: String, date: String) throws {
        // FormField 的标签组和真正日期输入同名；选后面的输入，避免先点击标签再异步转焦点。
        let fields = app.otherElements.matching(NSPredicate(format: "identifier == %@ OR label == %@", id, label))
        XCTAssertTrue(fields.firstMatch.waitForExistence(timeout: 3))
        let field = try XCTUnwrap(fields.allElementsBoundByIndex.last)
        field.tap()
        let parts = date.split(separator: "-").map { Int($0)! }
        let picker = app.datePickers.firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 3))
        // 直接选年/月，不按距今天的月数循环翻页；范围长期固定也不增加用例耗时。
        let heading = picker.buttons.matching(NSPredicate(format: "identifier IN %@", ["DatePicker.Show", "DatePicker.Hide"])).firstMatch
        // 已显示夹具的绝对年/月时只选择日；否则仍显式选年/月，不读取执行日期或循环翻页。
        if heading.value as? String != "\(parts[0])年\(parts[1])月" {
            heading.tap()
            let wheels = picker.pickerWheels.allElementsBoundByIndex
            let year = try XCTUnwrap(wheels.first { ($0.value as? String ?? "").filter(\.isNumber).count == 4 })
            let month = try XCTUnwrap(wheels.first { $0 != year })
            let yearValue = year.value as? String ?? ""
            year.adjust(toPickerWheelValue: "\(parts[0])" + (yearValue.hasSuffix("年") ? "年" : ""))
            let monthValue = month.value as? String ?? ""
            let formatter = DateFormatter()
            let targetMonth = monthValue.first?.isNumber == true
                ? monthValue.replacingOccurrences(of: "[0-9]+", with: "\(parts[1])", options: .regularExpression)
                : (formatter.shortMonthSymbols.contains(monthValue) ? formatter.shortMonthSymbols : formatter.monthSymbols)[parts[1] - 1]
            month.adjust(toPickerWheelValue: targetMonth)
            heading.tap()
        }
        picker.buttons.containing(.staticText, identifier: "\(parts[2])").firstMatch.tap()
        app.buttons.matching(NSPredicate(format: "label IN %@", ["完成", "Done"])).firstMatch.tap()
        XCTAssertFalse(picker.exists, "日期选择未完成")
    }

    private func reportFixtureScope() throws {
        let fixture = try reportFixture()
        let dimension = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", "report-dimension", "维度")).firstMatch
        if !dimension.exists { tap("收支报表") }
        tap("全部")
        let range = app.buttons["修改日期，当前\(fixture.startDate) 至 \(fixture.endDate)"]
        let funding = app.buttons["修改资金渠道，当前报表现金"]
        // 只复用真实页面已应用的同一绝对范围和专用渠道，不沿用默认或任意旧条件。
        if range.exists && funding.exists { return }
        let clear = app.buttons.matching(NSPredicate(format: "label == %@", "清除全部筛选")).firstMatch
        if clear.exists && clear.isHittable { clear.tap() }
        tap("筛选")
        tap("不限")
        // 局部夹具的精确候选可直接点选；完整账本中候选未呈现时仍走真实搜索。
        // role=option 在 WebKit AX 中可为 Other，不能只查询 Button。
        let candidate = matching("报表现金").allElementsBoundByIndex.last { element in
            let frame = element.frame
            return !frame.isNull && !frame.isInfinite && frame.width > 0 && frame.height > 0
                && app.frame.contains(CGPoint(x: frame.midX, y: frame.midY)) && element.isHittable
        }
        if let candidate {
            candidate.tap()
            print("REPORT_TOUCH_FUNDING_VISIBLE_SELECTED")
        } else {
            tap("搜索选项")
            let search = entryField("report-funding-search", "搜索资金渠道")
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
            pasteIntoSearch(search, text: "报表现金")
            expectValue(search, "报表现金")
            tap("报表现金")
            print("REPORT_TOUCH_FUNDING_SEARCH_SELECTED")
        }
        selectReportControl("report-range", label: "日期范围", option: "指定日期")
        try setReportDate("report-start-date", label: "开始日期", date: fixture.startDate)
        try setReportDate("report-end-date", label: "结束日期", date: fixture.endDate)
        tap("应用筛选")
        XCTAssertTrue(range.waitForExistence(timeout: 3), "必须应用夹具的精确绝对日期范围")
        XCTAssertTrue(funding.waitForExistence(timeout: 3), "必须应用夹具的精确资金渠道")
    }

    private func expectReportAmount(_ label: String) {
        // MoneyValue 的 AX 标签包含正负号。用精确金额节点验收，不走 Any/OCR 的通用后备。
        let amount = app.staticTexts.matching(NSPredicate(format: "label == %@", label)).firstMatch
        XCTAssertTrue(amount.waitForExistence(timeout: 3), "报表金额必须为 \(label)")
    }

    func test36ReportOverview() throws {
        try reportFixtureScope()
        selectReportControl("report-dimension", label: "维度", option: "收支概览")
        for amount in ["+¥1,000", "-¥15", "+¥3", "-¥12", "+¥988"] {
            expectReportAmount(amount)
        }
        print("REPORT_TOUCH_OVERVIEW_EXACT_TOTALS")
    }

    func test00PrepareReportApp() {
        // 搜索筛选需要本轮 WebView 的完整原生键盘；在导航前复用既有就绪检查。
        test00DebugKeyboardReady()
        // 先等真实导航链接，避免页面尚未呈现时触摸及无谓加载 OCR；冷 AX 才用既有截图后备。
        // 只有真实维度控件出现且可用才算启动就绪，不依赖可能被既有提示挡住的页首标题。
        let report = app.links.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", "收支报表", "收支报表 ")).firstMatch
        if report.waitForExistence(timeout: 10) { report.tap() }
        else { tapVisibleText("报表") }
        let dimension = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", "report-dimension", "维度")).firstMatch
        XCTAssertTrue(dimension.waitForExistence(timeout: 3), "报表页面尚未就绪")
        XCTAssertTrue(dimension.isEnabled)
        print("REPORT_TOUCH_APP_READY")
    }

    // XCTest 按名称排序：总览之后、test37 粒度之前准备；参数排列不能保证执行顺序。
    // 准备与粒度断言分别受原有 60 秒预算约束，仍走真实筛选/选择器。
    func test36ReportTimePreparation() throws {
        try reportFixtureScope()
        selectReportControl("report-dimension", label: "维度", option: "时间趋势")
        selectReportControl("report-metric", label: "查看指标", option: "结余")
        appears("结余趋势")
        print("REPORT_TOUCH_TIME_PREPARED")
    }

    private func verifyReportGrains(_ grains: [String]) throws {
        appears("结余趋势")
        expectValue(reportControl("report-dimension", label: "维度"), "时间趋势")
        expectValue(reportControl("report-metric", label: "查看指标"), "结余")
        let fixture = try reportFixture()
        for grain in grains {
            selectReportControl("report-grain", label: "时间粒度", option: grain)
            let expected = try XCTUnwrap(fixture.periods[grain], "未知粒度 \(grain)")
            let period = reportControl("time-point", label: "查看时段")
            let drill = app.buttons.matching(NSPredicate(format: "label == %@", "查看\(expected)的结余明细")).firstMatch
            // 刷新/失败保留旧快照及相同金额：必须等对应时段发布且 fieldset 内控件重新可用。
            let amounts = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "¥988"))
            let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                period.value as? String == expected && period.isEnabled
                    && drill.exists && drill.isEnabled && amounts.count == 3
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 3), .completed, "粒度 \(grain) 必须发布 \(expected) 并恢复下钻，范围/当期/累计均为 988.00")
            appears("累计至该时段")
            print("REPORT_TOUCH_GRAIN_VERIFIED \(grain) period=\(expected) ready=true range=988.00 current=988.00 cumulative=988.00")
        }
    }

    func test37ReportTimeGrains() throws {
        try verifyReportGrains(["按日", "按周", "按月"])
        print("REPORT_TOUCH_DAY_WEEK_MONTH_AND_CUMULATIVE")
    }

    // 与日/周/月分开，各自可在原有 60 秒预算内定位，不放宽全套超时。
    func test37ReportTimeGrainsQuarterYear() throws {
        try verifyReportGrains(["按季", "按年"])
        print("REPORT_TOUCH_QUARTER_YEAR_AND_CUMULATIVE")
    }

    func test38ReportDrillReturn() throws {
        try reportFixtureScope()
        selectReportControl("report-dimension", label: "维度", option: "时间趋势")
        selectReportControl("report-metric", label: "查看指标", option: "净支出")
        let detail = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "的净支出明细")).firstMatch
        XCTAssertTrue(detail.waitForExistence(timeout: 3))
        detail.tap()
        appears("已加载 2 笔")
        tapLedgerRow("报表苹果", kind: "支出")
        replaceEntryField("expense-paid-amount", "实付金额", "16")
        dismissEntryKeyboard()
        tap("保存修改")
        disappears(matching("编辑支出").firstMatch)
        tap("返回报表")
        appears("净支出趋势")
        // Trend metrics retain their original positive magnitude; overview outflows use a minus sign.
        // Verify all three refreshed readouts and the original period, not an unrelated matching amount.
        let fixture = try reportFixture()
        let grain = try XCTUnwrap(reportControl("report-grain", label: "时间粒度").value as? String)
        let expected = try XCTUnwrap(fixture.periods[grain])
        let period = reportControl("time-point", label: "查看时段")
        let drill = app.buttons["查看\(expected)的净支出明细"]
        // WebKit combines the inline range caption with its amount, while the two readouts are separate nodes.
        let range = app.staticTexts["范围合计 ¥13"]
        let amounts = app.staticTexts.matching(NSPredicate(format: "label == %@", "¥13"))
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            period.value as? String == expected && period.isEnabled
                && drill.exists && drill.isEnabled && range.exists && amounts.count == 2
        }, object: nil)
        let refreshed = XCTWaiter.wait(for: [ready], timeout: 3)
        if refreshed != .completed {
            let labels = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "13")).allElementsBoundByIndex.map { $0.label }
            print("REPORT_DRILL_READOUT period=\(period.value ?? "nil") expected=\(expected) enabled=\(period.isEnabled) drill=\(drill.exists)/\(drill.isEnabled) exactCount=\(amounts.count) labels=\(labels)")
        }
        XCTAssertEqual(refreshed, .completed,
                       "返回后范围/当期/累计均须为正净支出 ¥13，且原时段及下钻恢复就绪")
        print("REPORT_TOUCH_NET_DRILL_EDIT_RETURN_REFRESH")
    }

    func test00PrepareDimensionReport() throws {
        test00DebugKeyboardReady()
        // Scope preparation already navigates to the report. Check readiness after
        // applying the exact range instead of repeating navigation before it.
        try reportFixtureScope()
        let dimension = reportControl("report-dimension", label: "维度")
        XCTAssertTrue(dimension.isEnabled, "报表页面尚未就绪")
        print("REPORT_TOUCH_APP_READY")
        print("REPORT_DIMENSION_SCOPE_READY")
    }

    /// WKWebView 可把被固定底栏遮挡的行报告为 hittable；触摸前还需让行中心进入内容视口。
    private func revealReportRow(_ row: XCUIElement) {
        for _ in 0..<5 {
            let frame = row.frame
            if row.isHittable && frame.midY > app.frame.minY + 100 && frame.midY < app.frame.maxY - 140 { return }
            if frame.midY < app.frame.minY + 100 { app.webViews.firstMatch.swipeDown() }
            else { app.webViews.firstMatch.swipeUp() }
        }
        XCTAssertTrue(row.isHittable && row.frame.midY > app.frame.minY + 100 && row.frame.midY < app.frame.maxY - 140,
                      "排行行必须位于内容视口，避免误点固定底栏")
    }

    /// 仅触摸原排行和返回入口；金额/组成由随后的 SQLite 只读回读校验。
    private func verifyDimension(_ title: String, group: String) {
        selectReportControl("report-dimension", label: "维度", option: title)
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", group, "条")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5), "\(title) 必须读取本地排行")
        revealReportRow(row)
        XCTAssertTrue(row.isEnabled && row.isHittable, "新快照就绪后才允许下钻")
        row.tap()
        let counts = ["分类结构": 7, "商品排行": 3, "支付方式": 7, "购买渠道": 6, "常用地点": 6,
                      "消费习惯": 7, "价格观察": 1, "消费频次": 4]
        let count = counts[title] ?? 1
        // The exact loaded count is below longer drill-down lists; bring it into the content viewport.
        let summary = app.staticTexts["已加载 \(count) 笔"]
        XCTAssertTrue(summary.waitForExistence(timeout: 5))
        let navigation = app.otherElements.matching(NSPredicate(format: "label BEGINSWITH %@", "主导航")).firstMatch
        XCTAssertTrue(navigation.exists)
        let top = app.frame.minY + 100
        let bottom = navigation.frame.minY
        for _ in 0..<5 {
            if summary.frame.minY >= top && summary.frame.maxY <= bottom { break }
            app.webViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(summary.frame.minY >= top && summary.frame.maxY <= bottom,
                      "下钻条数须完整显示在原底栏上方")
        XCTAssertEqual(summary.label, "已加载 \(count) 笔")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "返回报表")).firstMatch.exists)
        tap("返回报表")
        expectValue(reportControl("report-dimension", label: "维度"), title)
        print("REPORT_DIMENSION_DRILL_RETURN " + title + " count=\(count)")
    }

    func test40ExpenseDimensionGroups() throws {
        try reportFixtureScope()
        tap("支出")
        for (title, group) in [("分类结构", "一级分类"), ("商品排行", "商品与单位")] {
            verifyDimension(title, group: group)
        }
    }

    func test41ExpenseDimensionAnalysis() throws {
        try reportFixtureScope()
        tap("支出")
        for (title, group) in [("消费习惯", "星期分布"), ("价格观察", "商品价格")] {
            verifyDimension(title, group: group)
        }
    }

    func test42IncomeDimensions() throws {
        try reportFixtureScope()
        tap("收入")
        for (title, group) in [("收入分类", "收入分类"), ("收款方式", "收款方式")] {
            verifyDimension(title, group: group)
        }
    }

    func test40ExpensePaymentChannels() throws {
        try reportFixtureScope()
        tap("支出")
        verifyDimension("支付方式", group: "支付方式")
        verifyDimension("购买渠道", group: "购买渠道")
    }

    func test40ExpenseLocations() throws {
        try reportFixtureScope()
        tap("支出")
        verifyDimension("常用地点", group: "常用地点")
    }

    func test41ExpenseFrequencyQuality() throws {
        try reportFixtureScope()
        tap("支出")
        verifyDimension("消费频次", group: "高频商品")
        verifyDimension("数据质量", group: "数据质量")
    }

    func test42IncomePayerName() throws {
        try reportFixtureScope()
        tap("收入")
        verifyDimension("付款方", group: "付款方")
        verifyDimension("收入名称", group: "收入名称")
    }

    func test42IncomeFrequency() throws {
        try reportFixtureScope()
        tap("收入")
        verifyDimension("收入频次", group: "收入频次")
    }

    func test43QualityThresholdDrill() throws {
        try reportFixtureScope()
        tap("支出")
        selectReportControl("report-dimension", label: "维度", option: "数据质量")
        appears("规则 expense-quality-v1")
        let high = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "异常高价线索", "15.01")).firstMatch
        XCTAssertTrue(high.waitForExistence(timeout: 5))
        revealReportRow(high)
        high.tap()
        appears("已加载 1 笔")
        // 明细金额合并在原行的 AX 控件中；通过既有编辑表单核对精确实付，不依赖独立 StaticText。
        tapLedgerRow("报表苹果", kind: "支出")
        appears("编辑支出")
        expectValue(entryField("expense-paid-amount", "实付金额"), "15.01")
        tap("关闭")
        tap("返回报表")
        expectValue(reportControl("report-dimension", label: "维度"), "数据质量")
        print("REPORT_QUALITY_THRESHOLD_DRILL_READONLY")
    }

    func test39ReportComparison() throws {
        try reportFixtureScope()
        selectReportControl("report-dimension", label: "维度", option: "时间趋势")
        tap("范围对比")
        appears("账本可信历史覆盖晚于", containing: true)
        let evidence = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        evidence.name = "report-incomplete-history"
        evidence.lifetime = .keepAlways
        add(evidence)
        tap("知道了")
        print("REPORT_TOUCH_INCOMPLETE_HISTORY_REASON")
    }

    private func recoverInternalSnapshot(startup: Bool) {
        let expected: String
        do {
            let fields = try OwnedSimulatorTestContext.requestedScenario().split(separator: ":").map(String.init)
            guard fields.count == 5, fields[0] == (startup ? "full-recovery-65" : "full-recovery-64"),
                  let entries = Int(fields[1]), (1...1_000_000).contains(entries),
                  let adjustments = Int(fields[2]), (0...1_000_000).contains(adjustments),
                  let drafts = Int(fields[3]), (0...2).contains(drafts), UUID(uuidString: fields[4]) != nil else {
                XCTFail("完整恢复夹具的预置计数或归属无效"); return
            }
            expected = "账目 \(entries) 笔，调整 \(adjustments) 笔，草稿 \(drafts) 份。"
        } catch {
            let error = error as NSError
            guard error.domain == "OwnedSimulatorTestContext", error.code == 1,
                  error.localizedDescription.contains("（missing-scenario）") else {
                XCTFail("恢复夹具清单无效：\(error)"); return
            }
            expected = "账目 3 笔，调整 1 笔，草稿 2 份。"
        }
        if startup {
            appears("账本暂不可用")
            tap("恢复账本")
        } else {
            dataAction("最近数据管理结果")
            tap("恢复内部快照")
        }
        let source = app.buttons.matching(NSPredicate(format:"label CONTAINS %@",startup ? "2026/11/02" : "2026/11/01")).firstMatch
        XCTAssertTrue(source.waitForExistence(timeout:10),"必须显示夹具的历史快照")
        XCTAssertTrue(source.isEnabled)
        source.tap()
        XCTAssertTrue(app.staticTexts[expected].waitForExistence(timeout:10))
        let preview = XCTAttachment(screenshot:XCUIScreen.main.screenshot())
        preview.name = startup ? "startup-recovery-preview" : "snapshot-recovery-preview"
        preview.lifetime = .keepAlways
        add(preview)
        tap("确认恢复范围")
        appears("用备份替换当前账本？")
        tap("取消")
        appears("确认恢复范围")
        tap("确认恢复范围")
        tap("确认恢复")
        appears("记一笔")
        dataAction("最近数据管理结果")
        dataStatusText("备份已恢复")
        tap("关闭")
        print(startup ? "STARTUP_SNAPSHOT_RECOVERY_VERIFIED" : "INTERNAL_SNAPSHOT_RECOVERY_VERIFIED")
    }
    func test54InternalSnapshotRecovery() { recoverInternalSnapshot(startup:false) }
    func test55StartupSnapshotRecovery() { recoverInternalSnapshot(startup:true) }

    private static let dataFileStem = "T12-backup-" + UUID().uuidString.prefix(8)
    private static let csvFileStem = "T12-csv-" + UUID().uuidString.prefix(8)
    private func dataAction(_ title: String) {
        let link = app.links.matching(NSPredicate(format: "label == %@","我的")).firstMatch
        if link.exists { link.tap() } else { tap("我的") }
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@",title)).firstMatch
        for _ in 0..<3 {
            if row.exists && row.isHittable && row.frame.midY < app.frame.maxY - 85 { break }
            app.webViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
    }
    private func dataStatusText(_ prefix: String) {
        let text = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@",prefix)).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10), "未显示数据操作结果：" + prefix)
    }
    private func password(_ value: String) {
        let field = app.secureTextFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5),app.debugDescription)
        let expectLength = { (expected: Int) in
            // 安全输入的掩码可能晚于输入事件刷新。只重新读取长度，不重发输入或输出口令。
            let deadline = ProcessInfo.processInfo.systemUptime + 3
            var observed: Int?
            let matches = NSPredicate { _, _ in
                guard ProcessInfo.processInfo.systemUptime < deadline,
                      let snapshot = try? self.app.secureTextFields.firstMatch.snapshot() else { return false }
                let length = (snapshot.value as? String ?? "").count
                guard ProcessInfo.processInfo.systemUptime <= deadline else { return false }
                observed = length
                return length == expected
            }
            if matches.evaluate(with: nil) { return }
            let remaining = max(0, deadline - ProcessInfo.processInfo.systemUptime)
            let ready = XCTNSPredicateExpectation(predicate: matches, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: remaining), .completed,
                           "安全输入回读超出原窗口，期望长度 \(expected)，实际长度 \(String(describing: observed))")
        }
        expectLength(0)
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3))
        // 键盘出现不等于 WebKit 安全输入连接已经可用；先建立并回读一次可逆输入。
        field.tap()
        field.typeText("x")
        expectLength(1)
        field.typeText(XCUIKeyboardKey.delete.rawValue)
        expectLength(0)
        field.typeText(value)
        expectLength(value.count)
        dismissEntryKeyboard()
        expectLength(value.count)
    }
    private func cancelNativeFile() {
        // 取消只要求导出面板就绪；系统不保证每次都展示文件名编辑框。
        let save = app.buttons["DOCPicker.actionButton"]
        XCTAssertTrue(save.waitForExistence(timeout: 20), app.debugDescription)
        XCTAssertTrue(save.isEnabled)
        // 当前保存目录只有返回/保存；使用系统 sheet 的原生下拉取消。
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5,dy: 0.07)).press(forDuration: 0.05,
            thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5,dy: 0.8)))
    }
    private func nativeButton(_ labels: [String]) {
        let button = app.buttons.matching(NSPredicate(format: "label IN %@",labels)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 5),app.debugDescription)
        button.tap()
    }
    private func localFilesLocation() {
        // 只在本机文件提供器保存合成数据，不能走个人 iCloud；目录由原生面板记忆。
        let local = app.otherElements.matching(NSPredicate(format: "identifier BEGINSWITH %@",
            "DOC.browsingRoot Source: com.apple.FileProvider.LocalStorage")).firstMatch
        XCTAssertTrue(local.waitForExistence(timeout: 20), app.debugDescription)
        let current = app.navigationBars.buttons.matching(NSPredicate(format: "label BEGINSWITH %@","我的账单,")).firstMatch
        if !current.exists {
            let folder = app.cells.matching(NSPredicate(format: "label CONTAINS %@","我的账单")).firstMatch
            XCTAssertTrue(folder.waitForExistence(timeout: 5))
            folder.tap()
        }
    }
    private func saveNativeFile(_ stem: String) {
        let field = app.textFields["DOCPicker.filenameTextField"]
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        field.tap()
        let old = field.value as? String ?? ""
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.99,dy: 0.5)).tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue,count: max(1,old.count)))
        field.typeText(stem)
        expectValue(field,stem)
        localFilesLocation()
        nativeButton(["Save","存储","保存","Export","导出"])
    }
    private func selectBackupFile() {
        tap("选择备份文件")
        localFilesLocation()
        let file = app.cells.matching(NSPredicate(format: "label CONTAINS %@",Self.dataFileStem)).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 8),app.debugDescription)
        file.tap()
        XCTAssertTrue(app.buttons["校验备份"].waitForExistence(timeout: 10))
    }
    func test44DataCsv() {
        // 明细和我的都含同名导出入口；复用可见控件选择器，避免缓存页面的首个 AX 节点。
        tap("我的")
        tap("导出数据")
        cancelNativeFile()
        tap("导出数据")
        saveNativeFile(Self.csvFileStem)
        // 系统文件面板退出与 App 结果显示是两个阶段；不能从 Save 点按返回
        // 就推定已回到页面，仍保留各自原有的 10 秒等待和整例预算。
        disappears(app.buttons["DOCPicker.actionButton"])
        appears("已导出", containing: true)
        print("DATA_MANAGEMENT_TOUCH_CSV_SAVED")
    }
    func test45DataBackupCancel() {
        dataAction("创建完整备份")
        password("T12-safe-password")
        tap("创建并保存备份")
        cancelNativeFile()
        dataStatusText("已取消保存")
        XCTAssertFalse(app.secureTextFields.firstMatch.exists,"已生成的备份不能展示可修改但不生效的密码框")
        print("DATA_MANAGEMENT_TOUCH_BACKUP_CANCEL")
    }
    func test45DataBackupSave() {
        appears("重新保存备份")
        tap("重新保存备份")
        saveNativeFile(Self.dataFileStem)
        dataStatusText("完整备份已保存")
        tap("关闭")
        print("DATA_MANAGEMENT_TOUCH_BACKUP_CANCEL_SAVE")
    }
    func test46DataWrongPassword() {
        dataAction("从文件恢复")
        selectBackupFile()
        password("wrong-password")
        tap("校验备份")
        appears("备份密码不正确或文件已损坏。")
        tap("关闭")
        print("DATA_MANAGEMENT_TOUCH_WRONG_PASSWORD_REJECTED")
    }
    func test47DataRestorePreviewCancel() {
        tap("记一笔")
        tap("收入")
        expectValue(entryField("income-amount","收入金额"),"222")
        tap("保存收入")
        dataStatusText("收入已保存")
        dataAction("从文件恢复")
        selectBackupFile()
        password("T12-safe-password")
        tap("校验备份")
        appears("确认恢复范围")
        tap("确认恢复范围")
        appears("用备份替换当前账本？")
        tap("取消")
        appears("确认恢复范围")
        // 保留已校验预览给下一项；不重新解密或重新准备夹具。
        print("DATA_MANAGEMENT_TOUCH_RESTORE_PREVIEW_CANCELLED")
    }
    func test48DataRestoreConfirm() {
        tap("确认恢复范围")
        tap("确认恢复")
        appears("记一笔")
        dataAction("最近数据管理结果")
        dataStatusText("备份已恢复")
        tap("关闭")
        print("DATA_MANAGEMENT_TOUCH_RESTORE_CONFIRMED")
    }
    func test49DataClearCancelConfirm() {
        dataAction("清空本机数据")
        appears("清空本机全部数据？")
        tap("取消")
        dataAction("清空本机数据")
        tap("确认清空")
        appears("记一笔")
        dataAction("最近数据管理结果")
        dataStatusText("本机数据已清空")
        tap("关闭")
        app.terminate()
        app.launch()
        activateWebContent()
        appears("记一笔")
        dataAction("最近数据管理结果")
        dataStatusText("本机数据已清空")
        tap("关闭")
        print("DATA_MANAGEMENT_TOUCH_CLEAR_CANCEL_REOPEN")
    }
    func test50DataExternalRestore() {
        dataAction("从文件恢复")
        // 清空后首次重开要等刷新完成；保留原按钮的 10 秒窗口，只点击一次实际中心。
        let backupFileButton = app.buttons["选择备份文件"]
        let backupPickerReady = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard backupFileButton.exists && backupFileButton.isEnabled && backupFileButton.isHittable else { return false }
            let frame = backupFileButton.frame
            return !frame.isNull && !frame.isInfinite && frame.width > 0 && frame.height > 0 &&
                self.app.frame.contains(CGPoint(x: frame.midX, y: frame.midY))
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [backupPickerReady], timeout: 10), .completed)
        print("EXTERNAL_RESTORE_PICKER_READY \(backupFileButton.frame)")
        backupFileButton.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        localFilesLocation()
        let file = app.cells.matching(NSPredicate(format: "label CONTAINS %@", Self.dataFileStem)).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 8), app.debugDescription)
        file.tap()
        XCTAssertTrue(app.buttons["校验备份"].waitForExistence(timeout: 10))
        password("T12-safe-password")
        tap("校验备份")
        appears("确认恢复范围")
        tap("确认恢复范围")
        tap("确认恢复")
        appears("记一笔")
        dataAction("最近数据管理结果")
        dataStatusText("备份已恢复")
        tap("关闭")
        tap("记一笔")
        tap("收入")
        expectValue(entryField("income-amount","收入金额"),"222")
        tap("支出")
        expectValue(entryField("expense-paid-amount","实付金额"),"77")
        print("DATA_MANAGEMENT_TOUCH_EXTERNAL_RESTORE_DRAFTS")
    }

}
