import { describe, expect, it } from "vitest";
import {
  build3dSlideTransitionCss,
  computeMorphTransitionKeyframes,
  dispatchShapeClickTrigger,
  extractEmbeddedMediaTracksFromSlideXml,
  layoutSmartArtNodes,
  parseSmartArtDataModelItems,
  sampleOoxmlMotionPath
} from "../WppFrontierAnimationAndMediaEngine";

describe("第四阶段 A-01..A-05 演示文稿动作路径、触发器、SmartArt、Morph/3D 与音视频实证", () => {
  it("A-01: 动作路径 animMotion 路径解析与坐标采样", () => {
    const mid = sampleOoxmlMotionPath("M 0 0 L 1 0.5 E", 0.5, false);
    expect(mid.x).toBeCloseTo(0.5, 4);
    expect(mid.y).toBeCloseTo(0.25, 4);
    const end = sampleOoxmlMotionPath("M 0 0 C 0.2 0.8 0.8 0.8 1 0 E", 1, true);
    expect(end.x).toBeCloseTo(1, 4);
    expect(end.y).toBeCloseTo(0, 4);
  });

  it("A-02: 交互触发器 interactiveSeq 精确命中指定形状序列", () => {
    const seqs = [
      { triggerShapeId: "btn-1", targetShapeIds: ["box-1"], effectName: "fadeIn" },
      { triggerShapeId: "btn-2", targetShapeIds: ["box-2"], effectName: "flyIn" }
    ];
    const hit = dispatchShapeClickTrigger(seqs, "btn-2");
    expect(hit.length).toBe(1);
    expect(hit[0].targetShapeIds).toEqual(["box-2"]);
  });

  it("A-03: SmartArt dgm:dataModel 节点提取与 5 大核心布局动态重算", () => {
    const dgmXml =
      '<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      '<dgm:ptLst><dgm:pt type="node"><dgm:t><a:p><a:r><a:t>需求</a:t></a:r></a:p></dgm:t></dgm:pt>' +
      '<dgm:pt type="node"><dgm:t><a:p><a:r><a:t>设计</a:t></a:r></a:p></dgm:t></dgm:pt>' +
      '<dgm:pt type="node"><dgm:t><a:p><a:r><a:t>发布</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>';
    const items = parseSmartArtDataModelItems(dgmXml);
    expect(items).toEqual(["需求", "设计", "发布"]);
    const procBoxes = layoutSmartArtNodes(items, "process");
    expect(procBoxes[1].x).toBeGreaterThan(procBoxes[0].x);
    const cycleBoxes = layoutSmartArtNodes(items, "cycle");
    expect(cycleBoxes.length).toBe(3);
    const hierBoxes = layoutSmartArtNodes(items, "hierarchy");
    expect(hierBoxes[1].y).toBeGreaterThan(hierBoxes[0].y);
  });

  it("A-04 & A-05: Morph 平滑过渡插值、3D 切换矩阵与内嵌音视频轨道解析", () => {
    const frames = computeMorphTransitionKeyframes(
      [{ id: "s1", matchKey: "!!hero", x: 100, y: 100, width: 100, height: 50, rotateDeg: 0, opacity: 1 }],
      [{ id: "s2", matchKey: "!!hero", x: 300, y: 200, width: 200, height: 100, rotateDeg: 90, opacity: 1 }],
      0.5
    );
    expect(frames[0].x).toBe(200);
    expect(frames[0].rotateDeg).toBe(45);
    expect(build3dSlideTransitionCss("cube", 0.5)).toContain("rotateY(-45.00deg)");

    const slideXml =
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<a:audioFile r:link="rIdAudio1"/><a:videoFile r:link="rIdVideo2"/></p:sld>';
    const tracks = extractEmbeddedMediaTracksFromSlideXml(slideXml);
    expect(tracks.map((t) => `${t.mediaType}:${t.relId}`)).toEqual(["audio:rIdAudio1", "video:rIdVideo2"]);
  });
});
